import type {
  AgentSession,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { createOverlay, formatBtwTitle } from "./overlay";
import {
  createSideSession,
  createSideSessionSetup,
  summarize,
  trackSideEvent,
  type BtwState,
  type Exchange,
} from "./session";
import { getBtwModel, getBtwTools, type BtwOverrides, type BtwToolName } from "./settings.ts";
import { recordBtwUsage } from "./usage.ts";

const EXCHANGE_ENTRY = "btw-exchange";
const MODEL_ENTRY = "btw-model";
const RESET_ENTRY = "btw-reset";

const CONTINUE = "Continue side thread";
const FRESH = "Start fresh";
const KEEP = "Keep side thread";
const INJECT = "Inject summary into main chat";

export default function btw(pi: ExtensionAPI) {
  const state: BtwState = { thread: [], busy: false };
  let overrides: BtwOverrides = {};
  const setup = createSideSessionSetup();

  function restore(ctx: ExtensionContext): void {
    state.thread = [];
    overrides = {};
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      if (entry.customType === MODEL_ENTRY) overrides = entry.data as BtwOverrides;
      if (entry.customType === RESET_ENTRY) state.thread = [];
      if (entry.customType === EXCHANGE_ENTRY) state.thread.push(entry.data as Exchange);
    }
  }

  function reset(): void {
    if (state.thread.length === 0) return;
    state.thread = [];
    pi.appendEntry(RESET_ENTRY);
  }

  async function open(
    ctx: ExtensionCommandContext,
    initial: string,
    tools: readonly BtwToolName[],
  ): Promise<void> {
    function resolveModel() {
      const selection = getBtwModel(
        pi.getSettings(),
        {
          mainModel: ctx.model,
          mainThinkingLevel: pi.getThinkingLevel(),
          modelRegistry: ctx.modelRegistry,
        },
        overrides,
      );
      for (const warning of selection.warnings) ctx.ui.notify(warning, "warning");
      return selection;
    }
    let { model, thinkingLevel } = resolveModel();
    // Lives only while the overlay is open, so each opening sees the latest main conversation.
    let side: AgentSession | undefined;

    await ctx.ui.custom<void>(
      (tui, theme, keybindings, done) => {
        async function ask(question: string): Promise<void> {
          const pending: NonNullable<BtwState["pending"]> = { question, text: "", tools: [] };
          state.pending = pending;
          state.busy = true;
          tui.requestRender();
          try {
            if (side == null) {
              side = await createSideSession({
                ctx,
                model,
                thinkingLevel,
                thread: state.thread,
                tools,
                setup,
              });
              side.subscribe((event) => {
                // Count every new response, including tool-call rounds and reported usage on abort.
                if (event.type === "message_end" && event.message.role === "assistant") {
                  recordBtwUsage(pi, event.message, "Side question");
                }
                // Thinking deltas and other events that show nothing new skip the render.
                if (trackSideEvent(state.pending, event)) tui.requestRender();
              });
            }
            await side.prompt(question);
            const answer = side.messages.at(-1);
            if (answer?.role !== "assistant") throw new Error("No answer");
            if (answer.stopReason === "aborted") throw new Error("Stopped");
            if (answer.stopReason === "error")
              throw new Error(answer.errorMessage ?? "Request failed");

            const exchange: Exchange = { question, answer };
            state.thread.push(exchange);
            pi.appendEntry(EXCHANGE_ENTRY, exchange);
            state.pending = undefined;
          } catch (error) {
            pending.error = error instanceof Error ? error.message : String(error);
          } finally {
            state.busy = false;
            tui.requestRender();
          }
        }

        if (initial) void ask(initial);
        return createOverlay({
          tui,
          theme,
          keybindings,
          title: () => formatBtwTitle(model, thinkingLevel),
          getModels: () => ctx.modelRegistry.getAvailable(),
          getModel: () => model,
          onChange: (change) => {
            overrides = { ...overrides, ...change };
            pi.appendEntry(MODEL_ENTRY, overrides);
            ({ model, thinkingLevel } = resolveModel());
            // Rebuild on the next prompt with the new model and completed exchanges.
            side?.dispose();
            side = undefined;
          },
          state,
          onAsk: (question) => void ask(question),
          onEscape: () => {
            if (state.busy) void side?.abort();
            else done();
          },
        });
      },
      {
        overlay: true,
        overlayOptions: { width: "80%", minWidth: 60, maxHeight: "80%", anchor: "center" },
      },
    );

    side?.dispose();
    state.pending = undefined;

    if (state.thread.length === 0) return;
    if ((await ctx.ui.select("Close btw", [KEEP, INJECT])) !== INJECT) return;
    if (model == null) throw new Error("No model selected");
    ctx.ui.notify("Summarizing side thread…");
    // The side thread's model writes the summary, matching the model that held the conversation.
    const summary = await summarize(ctx, model, state.thread, (response) => {
      recordBtwUsage(pi, response, "Summary");
    });
    pi.sendUserMessage(`Summary of a side conversation:\n\n${summary}`, { deliverAs: "followUp" });
    reset();
  }

  pi.registerCommand("btw", {
    description: "ask a side question without derailing the main conversation",
    handler: async (args, ctx) => {
      const settings = pi.getSettings();
      const tools = getBtwTools(settings);
      const question = args.trim();
      if (!question && state.thread.length > 0) {
        const choice = await ctx.ui.select("btw", [CONTINUE, FRESH]);
        if (choice == null) return;
        if (choice === FRESH) reset();
      }
      await open(ctx, question, tools);
    },
  });

  pi.on("session_start", (_event, ctx) => {
    // A new, resumed, or reloaded session may have another cwd, resources, or providers.
    setup.clear();
    restore(ctx);
  });

  pi.on("session_shutdown", () => {
    setup.clear();
  });

  pi.on("session_tree", (_event, ctx) => {
    restore(ctx);
  });
}
