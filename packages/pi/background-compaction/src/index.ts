import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { compact, SettingsManager } from "@earendil-works/pi-coding-agent";

import { inPreparationWindow, prepareCheckpoint, unchangedPrefix } from "./checkpoint.ts";

interface Pending {
  ids: string[];
  model: string;
  threshold: number;
  keepRecentTokens: number;
  tokens: number;
  controller: AbortController;
  result: Promise<CompactionResult | undefined>;
  ready: boolean;
}

function report(ctx: ExtensionContext, message: string, status?: string) {
  if (ctx.mode !== "tui") return;
  ctx.ui.setStatus("background-compaction", status);
  ctx.ui.notify(`Background compaction: ${message}`, "info");
}

export default function backgroundCompaction(pi: ExtensionAPI) {
  let pending: Pending | undefined;
  let applying: CompactionResult | undefined;
  let failed = false;

  function reset(ctx: ExtensionContext) {
    pending?.controller.abort();
    pending = undefined;
    applying = undefined;
    failed = false;
    if (ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  }

  pi.on("session_shutdown", (_, ctx) => reset(ctx));
  pi.on("session_start", (_, ctx) => reset(ctx));
  pi.on("session_tree", (_, ctx) => reset(ctx));
  pi.on("model_select", (_, ctx) => reset(ctx));
  pi.on("session_compact_failed", (_, ctx) => reset(ctx));
  pi.on("before_agent_start", (_, ctx) => {
    if (!pending && ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  });
  pi.on("session_compact", (event, ctx) => {
    const applied =
      applying && event.fromExtension && event.compactionEntry.summary === applying.summary;
    reset(ctx);
    if (applied) {
      const tokens = event.compactionEntry.tokensBefore.toLocaleString();
      report(
        ctx,
        "applied the prepared summary. Later messages were kept.",
        `✓ Background summary applied at ${tokens} tokens`,
      );
    }
  });

  pi.on("turn_end", (event, ctx) => {
    const model = ctx.model;
    const usage = ctx.getContextUsage();
    if (
      !model ||
      !usage?.tokens ||
      failed ||
      event.message.role !== "assistant" ||
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return;
    const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(model);
    if (!settings.enabled) {
      if (pending) reset(ctx);
      return;
    }
    const threshold = usage.contextWindow - settings.reserveTokens;
    if (pending || !inPreparationWindow(usage.tokens, threshold)) return;

    const branch = ctx.sessionManager.getBranch();
    const preparation = prepareCheckpoint(branch, settings, usage.tokens);
    if (!preparation) return;
    const controller = new AbortController();
    const { signal } = controller;
    const start = Date.now();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const aborted = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    // The host registry resolves provider credentials. Do not copy them into the checkpoint.
    const request = compact(
      preparation,
      model,
      undefined,
      undefined,
      undefined,
      signal,
      pi.getThinkingLevel(),
      (target, context, options) => ctx.modelRegistry.streamSimple(target, context, options),
    );
    const result = Promise.race([request, aborted])
      .catch(() => undefined)
      .finally(() => clearTimeout(timeout));
    pending = {
      ids: branch.map((entry) => entry.id),
      model: `${model.provider}/${model.id}`,
      threshold,
      keepRecentTokens: settings.keepRecentTokens,
      tokens: usage.tokens,
      controller,
      result,
      ready: false,
    };
    report(
      ctx,
      `preparing a summary at ${usage.tokens.toLocaleString()} tokens.`,
      "Compaction: preparing…",
    );
    void result.then((summary) => {
      if (pending?.controller !== controller) return;
      if (signal.aborted || !summary?.summary.trim()) {
        pending = undefined;
        failed = true;
        report(ctx, "preparation failed or timed out. Pi will compact normally.");
        return;
      }
      pending.ready = true;
      report(
        ctx,
        `summary ready in ${((Date.now() - start) / 1000).toFixed(1)}s.`,
        "Compaction: ready",
      );
    });
  });

  pi.on("session_before_compact", async (event, ctx) => {
    const job = pending;
    if (!job) return undefined;
    const { settings, tokensBefore } = event.preparation;
    if (
      event.reason !== "threshold" ||
      event.customInstructions ||
      event.signal.aborted ||
      !ctx.model ||
      job.model !== `${ctx.model.provider}/${ctx.model.id}` ||
      job.keepRecentTokens !== settings.keepRecentTokens ||
      job.threshold !== ctx.model.contextWindow - settings.reserveTokens ||
      tokensBefore - job.tokens > job.threshold * 0.4 ||
      !unchangedPrefix(job.ids, event.branchEntries)
    ) {
      reset(ctx);
      report(ctx, "discarded the checkpoint. Pi will compact normally.");
      return undefined;
    }

    if (!job.ready) report(ctx, "waiting for the summary to finish.", "Compaction: waiting…");
    const cancel = () => job.controller.abort();
    event.signal.addEventListener("abort", cancel, { once: true });
    const summary = await job.result;
    event.signal.removeEventListener("abort", cancel);
    if (pending !== job || !summary || event.signal.aborted || job.controller.signal.aborted)
      return undefined;
    pending = undefined;
    applying = { ...summary, tokensBefore };
    return { compaction: applying };
  });
}
