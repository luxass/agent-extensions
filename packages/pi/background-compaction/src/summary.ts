import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { compact, SettingsManager } from "@earendil-works/pi-coding-agent";

import type { FailureReason } from "./failure-log.ts";
import { failureReason } from "./failure-log.ts";
import {
  reduceSummaryInput,
  summaryInputLimit,
  summaryInputTokens,
  summaryOutputLimit,
} from "./summary-budget.ts";
import { isMediaRejection, prepareReplay } from "./summary-prefix.ts";
import { checkpointInstructions, checkpointPrompt } from "./summary-prompt.ts";

type RegistryRequest = Parameters<ExtensionContext["modelRegistry"]["streamSimple"]>;
type SummaryStream = NonNullable<Parameters<typeof compact>[7]>;

type SummaryPart = "turn" | "history";

// Scale every attempt from the first rejection, not the last shortened prompt.
const shrinkSteps = [0.85, 0.7, 0.5, 0.35];
type Reduction = { first: number; step: number; rejected: number };

class InvalidSummaryFormat extends Error {}

function summaryPart(context: Parameters<SummaryStream>[1]): SummaryPart {
  const prompt = context.messages[1]?.content;
  return Array.isArray(prompt) &&
    prompt[0]?.type === "text" &&
    prompt[0].text.startsWith("# Conversation\n")
    ? "turn"
    : "history";
}

export function startSummary(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  branch: SessionEntry[],
  preparation: Parameters<typeof compact>[0],
  sent: Parameters<typeof summaryStream>[1],
  cacheDisabled = false,
) {
  const diagnostic = { route: "" };
  const controller = new AbortController();
  const { signal } = controller;
  const model = ctx.model;
  const thinking = pi.getThinkingLevel();

  async function generate(): Promise<CompactionResult | FailureReason | undefined> {
    if (!model) return undefined;
    const settings = SettingsManager.inMemory(pi.getSettings());
    const stream = summaryStream(
      ctx,
      sent,
      branch,
      preparation,
      settings,
      diagnostic,
      cacheDisabled,
    );
    const retry = settings.getRetrySettings();
    const result = await compact(
      preparation,
      model,
      undefined,
      undefined,
      checkpointInstructions,
      signal,
      thinking,
      stream,
      undefined,
      retry,
    );
    return signal.aborted ? undefined : result;
  }

  // Release a waiting turn even when the provider ignores cancellation.
  const aborted = new Promise<FailureReason | undefined>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve(signal.reason === "foreground timeout" ? "foreground timeout" : undefined);
      },
      { once: true },
    );
  });
  const result = Promise.race([generate(), aborted]).catch((error): FailureReason => {
    if (error instanceof InvalidSummaryFormat) return "invalid summary format";
    return oversized(error) ? "summary input too large" : failureReason(error);
  });
  return {
    result,
    cancel: () => controller.abort(),
    expire: () => controller.abort("foreground timeout"),
    diagnostic,
  };
}

// pi-coding-agent doesn't export pi-ai's overflow classifier. Only recover
// from explicit input-size failures, never rate limits or output truncation.
function payloadTooLarge(error: Error) {
  if ("status" in error && typeof error.status === "number" && error.status !== 400)
    return error.status === 413;
  return /^(?:413\b|[\w -]+ API error \(413\))|(?:request|payload|entity) too large/i.test(
    error.message.replaceAll("_", " "),
  );
}

function oversized(error: unknown) {
  if (!(error instanceof Error)) return false;
  if ("status" in error && typeof error.status === "number" && error.status !== 400)
    return error.status === 413;
  const message = error.message.replaceAll("_", " ");
  return (
    payloadTooLarge(error) ||
    /prompt (?:is )?too long/i.test(message) ||
    /context (?:length|window) exceeded|exceeds the context window|maximum context length/i.test(
      message,
    ) ||
    /prompt exceeds max length|context window exceeds limit|exceeded model token limit/i.test(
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
  settings = SettingsManager.inMemory({}),
  diagnostic = { route: "" },
  cacheDisabled = false,
): SummaryStream {
  // modelRegistry.streamSimple bypasses the agent SDK's request defaults.
  const provider = settings.getProviderRetrySettings();
  const network = {
    ...provider,
    timeoutMs: provider.timeoutMs ?? (settings.getHttpIdleTimeoutMs() || 2_147_483_647),
    websocketConnectTimeoutMs: settings.getWebSocketConnectTimeoutMs(),
  };
  const window = Math.min(
    ctx.model?.contextWindow ?? Infinity,
    ctx.getContextUsage?.()?.contextWindow ?? Infinity,
  );
  let replay = cacheDisabled
    ? "cache disabled"
    : prepareReplay(ctx, sent, branch, preparation, window, settings.getBlockImages());
  // A format reminder should not resend an input the provider already refused.
  const reductions = new Map<SummaryPart, Reduction>();
  const corrected = new Set<SummaryPart>();

  async function requestPart(
    kind: SummaryPart,
    ...[model, context, options]: Parameters<SummaryStream>
  ) {
    const limit = Math.min(model.maxTokens ?? Infinity, options?.maxTokens ?? Infinity);
    const send = async (
      request: RegistryRequest[1],
      settings: RegistryRequest[2],
      maxTokens: number,
      imageReplay = false,
    ) => {
      options?.signal?.throwIfAborted();
      // Some thinking adapters add their reasoning allowance to maxTokens.
      const stream = ctx.modelRegistry.streamSimple({ ...model, maxTokens }, request, {
        ...network,
        ...settings,
        maxTokens,
      });
      // Pi streams memoize result(). Inspect it here so a rejected half of
      // a split turn never forces the successful half to run again.
      const response = await stream.result();
      options?.signal?.throwIfAborted();
      if (response.stopReason === "aborted") throw new Error("Summary aborted");
      // Leave transient error responses to Pi's configured retry policy.
      if (response.stopReason === "error") {
        const error = new Error(response.errorMessage);
        if (oversized(error) || (imageReplay && isMediaRejection(error))) throw error;
      }
      return { stream, response };
    };

    const matched = typeof replay === "string" ? replay : replay(model, context, options);
    if (typeof matched === "string") {
      diagnostic.route = "standalone · " + matched;
    } else {
      const output = summaryOutputLimit(window, matched.input, limit);
      if (output) {
        try {
          diagnostic.route = "replay";
          const reply = await send(matched.context, matched.options, output, matched.hasImages);
          const { usage, stopReason } = reply.response;
          if (stopReason === "stop") {
            const read = usage?.cacheRead;
            diagnostic.route =
              read > 0
                ? "replay · cache hit"
                : read === 0 && usage.input + usage.cacheWrite > 0
                  ? "replay · cache miss"
                  : "replay · cache usage unavailable";
          }
          return reply;
        } catch (error) {
          // Removing media can solve a byte limit without sacrificing history.
          // A context overflow, however, counts against the reduction schedule.
          if (
            !(error instanceof Error && payloadTooLarge(error)) &&
            !(matched.hasImages && isMediaRejection(error))
          ) {
            if (!oversized(error)) throw error;
            reductions.set(kind, { first: matched.input, step: 0, rejected: matched.input });
          }
          replay = "provider rejected replay";
          diagnostic.route = "standalone · " + replay;
        }
      } else {
        diagnostic.route = "standalone · request exceeds budget";
      }
    }

    const fullSize = summaryInputTokens(context);
    const capacity = summaryInputLimit(window, limit);
    let reduction = reductions.get(kind);
    for (;;) {
      options?.signal?.throwIfAborted();
      let target = capacity;
      if (reduction) {
        const fraction = shrinkSteps[reduction.step];
        if (fraction === undefined) throw new Error("Summary input does not fit");
        target = Math.min(capacity, Math.floor(reduction.first * fraction));
      }
      const request =
        fullSize <= target ? context : reduceSummaryInput(context, preparation, target);
      if (!request) throw new Error("Summary input does not fit");
      const size = request === context ? fullSize : summaryInputTokens(request);
      // Dropping whole exchanges can yield the same text at several targets.
      if (reduction && size >= reduction.rejected) {
        reduction.step++;
        continue;
      }
      const output = summaryOutputLimit(window, size, limit);
      if (!output) throw new Error("Summary input does not fit");
      try {
        return await send(request, options, output);
      } catch (error) {
        if (!oversized(error)) throw error;
        reduction = {
          first: reduction?.first ?? size,
          step: (reduction?.step ?? -1) + 1,
          rejected: size,
        };
        reductions.set(kind, reduction);
      }
    }
  }

  return async (model, context, options) => {
    const kind = summaryPart(context);
    const heading = kind === "turn" ? "## Original Request" : "## Goal";
    // Pi may re-enter this stream after a transient error on the correction.
    // Keep the reminder and never grant a second correction for the same part.
    for (;;) {
      const prompt = checkpointPrompt(context, preparation, corrected.has(kind));
      const { stream, response } = await requestPart(kind, model, prompt, options);
      if (
        response.stopReason !== "stop" ||
        response.content.some((block) => block.type === "toolCall")
      )
        return stream;
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("")
        .trim();
      if (text.split("\n", 1)[0]?.trimEnd() === heading && text.slice(heading.length).trim())
        return stream;
      if (corrected.has(kind)) throw new InvalidSummaryFormat("Invalid summary format");
      corrected.add(kind);
    }
  };
}
