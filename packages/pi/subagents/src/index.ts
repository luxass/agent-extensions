import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { loadSubagentDefinitions } from "./agents.ts";
import { SubagentManager } from "./manager.ts";
import {
  SUBAGENT_MENTION_MESSAGE,
  subagentMentionAutocomplete,
  subagentMentionInstruction,
} from "./mentions.ts";
import { SUBAGENT_RESULT_MESSAGE, SubagentDelivery } from "./results.ts";
import { readSubagentSettings } from "./settings.ts";
import { reportSubagentsToRex } from "./terminal-status.ts";
import { registerAgentTool, registerSubagentTools } from "./tools.ts";
import { renderSubagentResultMessage } from "./ui/agent-card.ts";
import { openSubagentTimeline } from "./ui/agent-timeline.ts";
import { installBackgroundShortcut } from "./ui/background-shortcut.ts";
import { installSubagentCostStatus, SUBAGENT_COST_STATUS } from "./ui/cost-status.ts";
import { openSubagentViewer } from "./ui/viewer.ts";
import { installSubagentWidget } from "./ui/widget.ts";

/** Pi entry point for @luxass/pi-subagents. */
export default function piSubagents(pi: ExtensionAPI): void {
  let manager: SubagentManager | undefined;
  let delivery: SubagentDelivery | undefined;
  let removeShortcut: (() => void) | undefined;
  let stopRexStatus: (() => void) | undefined;

  pi.registerMessageRenderer(SUBAGENT_RESULT_MESSAGE, renderSubagentResultMessage);

  // Registered here, not in session_start: on /reload Pi redraws the chat before session_start,
  // and it can only draw the calls of tools it already knows.
  registerSubagentTools(pi, () => manager);

  pi.registerCommand("agents", {
    description: "Show agents and their conversations",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/agents needs the interactive terminal.", "error");
        return;
      }
      if (!manager) return;
      if (args.trim() === "timeline") return openSubagentTimeline(pi, ctx, manager);
      await openSubagentViewer(ctx, manager);
    },
  });

  // The manager waits for session_start because the factory has no ExtensionContext: no working
  // directory, no session id, and no trust decision yet. Pi runs this factory before it asks about
  // project trust, so project agents and settings could not be filtered there. Pi also runs
  // factories in invocations that never start a session. /new, /resume, /fork, and /reload load a
  // new runtime, so this runs again for each session.
  pi.on("session_start", async (_event, ctx: ExtensionContext) => {
    const warn = (message: string) => {
      if (ctx.hasUI) ctx.ui.notify(message, "warning");
      else console.error(`[pi-subagents] ${message}`);
    };
    const settings = readSubagentSettings(
      (pi.getSettings() as Record<string, unknown>).subagents,
      warn,
    );
    const definitions = await loadSubagentDefinitions(ctx.cwd, ctx.isProjectTrusted(), warn);
    const sessionId = ctx.sessionManager.getSessionId();
    manager = new SubagentManager(pi, ctx, sessionId, definitions, settings);
    manager.restore();
    delivery = new SubagentDelivery(pi, ctx, manager);
    // Again, now that the agent types are known, so the description can list them.
    registerAgentTool(pi, () => manager, manager.availableTypes());
    if (ctx.mode === "tui") {
      const current = manager;
      ctx.ui.addAutocompleteProvider(subagentMentionAutocomplete(() => current.availableTypes()));
      installSubagentWidget(ctx, current);
      if (!current.usesNativeUsage) installSubagentCostStatus(ctx, current);
      removeShortcut = installBackgroundShortcut(pi, ctx, current);
      stopRexStatus = reportSubagentsToRex(current);
    }
    // Last, so the tools exist when a restored result starts a main-model turn.
    delivery.branchChanged();
  });

  // A leading type mention asks the main model to start that type. The instruction stays hidden.
  pi.on("before_agent_start", (event, ctx) => {
    if (!manager || event.messageType !== "user" || ctx.mode !== "tui") return undefined;
    const instruction = subagentMentionInstruction(event.prompt, manager.availableTypes());
    if (!instruction) return undefined;
    return {
      message: { customType: SUBAGENT_MENTION_MESSAGE, content: instruction, display: false },
    };
  });

  // Requests are counted per agent_start, so grouping follows the user's request, not each turn.
  pi.on("agent_start", () => {
    if (manager) manager.requestId++;
    delivery?.agentStarted();
  });

  pi.on("turn_end", (event) => delivery?.turnEnded(event));

  pi.on("agent_settled", () => delivery?.agentSettled());
  pi.on("session_tree", () => delivery?.branchChanged());

  pi.on("session_shutdown", async (_event, ctx) => {
    // Delivery stops first, so aborted runs never deliver.
    delivery?.dispose();
    removeShortcut?.();
    removeShortcut = undefined;
    stopRexStatus?.();
    stopRexStatus = undefined;
    if (ctx.mode === "tui") {
      ctx.ui.setWidget("subagents", undefined);
      if (!manager?.usesNativeUsage) ctx.ui.setStatus(SUBAGENT_COST_STATUS, undefined);
    }
    delivery = undefined;
    const current = manager;
    manager = undefined;
    await current?.shutdown();
  });
}
