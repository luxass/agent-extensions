import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { compact } from "@earendil-works/pi-coding-agent";

import { reduceSummaryInput, summaryInputTokens, summaryOutputLimit } from "./summary-budget.ts";
import { prepareReplay } from "./summary-prefix.ts";

type RegistryRequest = Parameters<ExtensionContext["modelRegistry"]["streamSimple"]>;
type SummaryStream = NonNullable<Parameters<typeof compact>[7]>;

const continuation = [
  "Preserve exact identifiers, amounts, commands, file paths and unresolved user requirements.",
  "Record active work, blockers, the next action and which changes are uncommitted, pushed or under review.",
  "Keep prior decisions and facts unless newer messages supersede them. Mark completed work as done.",
].join(" ");

const reminder =
  "Return only the requested structured summary. Use the exact Markdown headings in the template.";

export function startSummary(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  branch: SessionEntry[],
  preparation: Parameters<typeof compact>[0],
  sent: Parameters<typeof summaryStream>[1],
) {
  const controller = new AbortController();
  const { signal } = controller;
  const model = ctx.model;
  const thinking = pi.getThinkingLevel();

  async function generate(): Promise<CompactionResult | undefined> {
    if (!model) return undefined;
    const stream = summaryStream(ctx, sent, branch, preparation);
    // One corrective request for a malformed reply, not for transport errors.
    for (const instructions of [continuation, continuation + " " + reminder]) {
      const result = await compact(
        preparation,
        model,
        undefined,
        undefined,
        instructions,
        signal,
        thinking,
        stream,
      );
      if (signal.aborted) return undefined;
      if (
        /^## (Goal|Original Request|Progress|Next Steps|Critical Context)\s*$/m.test(result.summary)
      )
        return result;
    }
    return undefined;
  }

  // One deadline for both split requests, size recovery and format correction.
  // Race the signal because a provider may ignore cancellation.
  const timeout = setTimeout(() => controller.abort(), 120_000);
  const aborted = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const result = Promise.race([generate(), aborted])
    .catch(() => undefined)
    .finally(() => clearTimeout(timeout));
  return { result, cancel: () => controller.abort() };
}

// pi-coding-agent doesn't export pi-ai's overflow classifier. Only recover
// from explicit input-size failures, never rate limits or output truncation.
function oversized(error: unknown) {
  if (!(error instanceof Error)) return false;
  if ("status" in error && typeof error.status === "number" && error.status !== 400)
    return error.status === 413;
  const message = error.message.replaceAll("_", " ");
  return (
    /^(?:413\b|[\w -]+ API error \(413\))/i.test(message) ||
    /(?:request|payload|entity) too large|prompt (?:is )?too long/i.test(message) ||
    /context (?:length|window) exceeded|exceeds the context window|maximum context length/i.test(
      message,
    ) ||
    /input token count.*exceeds the maximum/i.test(message)
  );
}

export function summaryStream(
  ctx: ExtensionContext,
  sent: Parameters<typeof prepareReplay>[1],
  branch: SessionEntry[],
  preparation: Parameters<typeof compact>[0],
): SummaryStream {
  const window = Math.min(
    ctx.model?.contextWindow ?? Infinity,
    ctx.getContextUsage?.()?.contextWindow ?? Infinity,
  );
  let replay = prepareReplay(ctx, sent, branch, preparation, window);
  // A format reminder should not resend an input the provider already refused.
  const reduced = new Set<"turn" | "history">();

  return async (model, context, options) => {
    const limit = Math.min(model.maxTokens ?? Infinity, options?.maxTokens ?? Infinity);
    const send = async (
      request: RegistryRequest[1],
      settings: RegistryRequest[2],
      maxTokens: number,
    ) => {
      options?.signal?.throwIfAborted();
      // Some thinking adapters add their reasoning allowance to maxTokens.
      const stream = ctx.modelRegistry.streamSimple({ ...model, maxTokens }, request, {
        ...settings,
        maxTokens,
        maxRetries: 0,
      });
      // Pi streams memoize result(). Inspect it here so a rejected half of
      // a split turn never forces the successful half to run again.
      const response = await stream.result();
      options?.signal?.throwIfAborted();
      if (response.stopReason === "aborted") throw new Error("Summary aborted");
      if (response.stopReason === "error") throw new Error(response.errorMessage);
      return stream;
    };

    const matched = replay?.(model, context, options);
    if (matched) {
      const output = summaryOutputLimit(window, matched.input, limit);
      if (output) {
        try {
          return await send(matched.context, matched.options, output);
        } catch (error) {
          if (!oversized(error)) throw error;
          replay = undefined;
        }
      }
    }

    const prompt = context.messages[1]?.content;
    const kind =
      Array.isArray(prompt) &&
      prompt[0]?.type === "text" &&
      prompt[0].text.startsWith("# Conversation\n")
        ? "turn"
        : "history";
    const output = summaryOutputLimit(window, summaryInputTokens(context), limit);
    if (output && !reduced.has(kind)) {
      try {
        return await send(context, options, output);
      } catch (error) {
        if (!oversized(error)) throw error;
      }
    }
    options?.signal?.throwIfAborted();
    reduced.add(kind);
    const smaller = reduceSummaryInput(context, preparation, window);
    const budget = smaller && summaryOutputLimit(window, summaryInputTokens(smaller), limit);
    if (!smaller || !budget) throw new Error("Summary input does not fit");
    return send(smaller, options, budget);
  };
}
