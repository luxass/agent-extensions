import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { compact, estimateTokens, SettingsManager } from "@earendil-works/pi-coding-agent";

import { cacheReport } from "./cache-report.ts";
import {
  inPreparationWindow,
  preparationStart,
  prepareCheckpoint,
  unchangedPrefix,
} from "./checkpoint.ts";
import { summaryStream } from "./summary-prefix.ts";
import { clearTestProgress, startTestProgress } from "./test-progress.ts";
import { parseThresholds, type TestThresholds } from "./thresholds.ts";

interface Pending {
  ids: string[];
  model: string;
  threshold: number;
  keepRecentTokens: number;
  tokens: number;
  controller: AbortController;
  result: Promise<CompactionResult | undefined>;
  ready: boolean;
  replaced: number;
  queued: boolean;
  short: boolean;
  usage?: CompactionResult["usage"];
}

function report(ctx: ExtensionContext, message: string, status?: string) {
  if (ctx.mode !== "tui") return;
  ctx.ui.setStatus("background-compaction", status);
  ctx.ui.notify(`Background compaction: ${message}`, "info");
}

export default function backgroundCompaction(pi: ExtensionAPI) {
  pi.registerFlag("background-compaction-cache", {
    type: "boolean",
    default: false,
    description: "Experiment with reusing Crow's main prompt for background summaries",
  });
  let sent: Parameters<typeof summaryStream>[1];
  let sentAt = 0;
  pi.on("context_with_system", (event, ctx) => {
    sentAt = Date.now();
    sent =
      pi.getFlag("background-compaction-cache") === true &&
      ctx.model?.api === "cliproxyapi-codex-responses"
        ? event.messages
        : undefined;
  });
  let pending: Pending | undefined;
  let applying: CompactionResult | undefined;
  let failed = false;
  let thresholds: TestThresholds | undefined;
  let manual: Pending | undefined;
  let stats = { prepared: 0, applied: 0, preparationMs: 0, waitMs: 0, saved: 0 };
  let saved = 0;
  let progress: ReturnType<typeof startTestProgress> | undefined;

  function limits(ctx: ExtensionContext) {
    const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
    const usage = ctx.getContextUsage();
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
    const threshold = contextWindow - settings.reserveTokens;
    return { settings, contextWindow, threshold, tokens: usage?.tokens };
  }

  function reset(ctx: ExtensionContext, keepDisplay = false) {
    if (!keepDisplay) clearTestProgress(ctx);
    progress = undefined;

    pending?.controller.abort();
    pending = undefined;
    manual = undefined;
    thresholds = undefined;
    applying = undefined;
    failed = false;
    if (ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  }

  function resetTranscript(ctx: ExtensionContext) {
    sent = undefined;
    reset(ctx);
  }

  pi.on("session_shutdown", (_, ctx) => resetTranscript(ctx));
  pi.on("session_start", (_, ctx) => {
    resetTranscript(ctx);
    stats = { prepared: 0, applied: 0, preparationMs: 0, waitMs: 0, saved: 0 };
  });
  pi.on("session_tree", (_, ctx) => resetTranscript(ctx));
  pi.on("model_select", (_, ctx) => resetTranscript(ctx));
  pi.on("session_compact_failed", (_, ctx) => reset(ctx));
  pi.on("before_agent_start", (_, ctx) => {
    if (!pending && ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  });
  function finish(ctx: ExtensionContext, applied: boolean, tokensBefore: number) {
    sent = undefined;
    if (applied && applying) progress?.afterApply(applying);
    else progress?.failed();
    reset(ctx, true);
    if (applied) {
      stats.applied++;
      stats.saved += saved;
      const tokens = tokensBefore.toLocaleString();
      report(
        ctx,
        "applied the prepared summary. Later messages were kept.",
        `✓ Background summary applied at ${tokens} tokens`,
      );
    }
  }

  pi.on("session_compact", (event, ctx) => {
    finish(
      ctx,
      event.fromExtension && event.compactionEntry.summary === applying?.summary,
      event.compactionEntry.tokensBefore,
    );
  });

  // A turn boundary draft doesn't fire session_compact. Confirm that Pi actually
  // committed it before showing a receipt or counting the savings.
  function confirmDraft(ctx: ExtensionContext) {
    if (!applying || manual) return;
    const entry = ctx.sessionManager.getBranch().findLast((item) => item.type === "compaction");
    if (
      entry?.type === "compaction" &&
      entry.summary === applying.summary &&
      entry.firstKeptEntryId === applying.firstKeptEntryId
    ) {
      finish(ctx, true, entry.tokensBefore);
    } else {
      progress?.failed();
      reset(ctx, true);
      report(ctx, "Pi did not save the requested checkpoint.");
    }
  }
  pi.on("turn_start", (_, ctx) => confirmDraft(ctx));
  pi.on("agent_end", (_, ctx) => confirmDraft(ctx));

  function prepare(ctx: ExtensionContext, force = false) {
    const model = ctx.model;
    const { settings, threshold, tokens } = limits(ctx);
    if (!model || !tokens || !settings.enabled || tokens >= threshold) return false;
    if (pending || (!force && failed)) return false;
    if (
      !force &&
      !(thresholds ? tokens >= thresholds.prepare : inPreparationWindow(tokens, threshold))
    )
      return false;

    const branch = ctx.sessionManager.getBranch();
    const normal = prepareCheckpoint(branch, settings, tokens);
    // Small test sessions often have less conversation than Pi's 20k retained tail.
    const preparation =
      normal ??
      (force || thresholds
        ? prepareCheckpoint(branch, { ...settings, keepRecentTokens: 1 }, tokens)
        : undefined);
    if (!preparation) return false;
    failed = false;
    const controller = new AbortController();
    const { signal } = controller;
    if ((force || thresholds) && ctx.mode === "tui") {
      progress = startTestProgress(
        ctx,
        thresholds?.apply ?? threshold,
        preparation.firstKeptEntryId,
      );
    }
    const start = Date.now();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const aborted = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    // Avoid replaying an idle session's full prefix on a likely cold cache.
    const recent = start - sentAt < 5 * 60_000 ? sent : undefined;
    // The host registry resolves provider credentials. Do not copy them into the checkpoint.
    const request = compact(
      preparation,
      model,
      undefined,
      undefined,
      undefined,
      signal,
      pi.getThinkingLevel(),
      summaryStream(ctx, recent, branch, preparation),
    );
    const result = Promise.race([request, aborted])
      .catch(() => undefined)
      .finally(() => clearTimeout(timeout));
    pending = {
      ids: branch.map((entry) => entry.id),
      model: `${model.provider}/${model.id}`,
      threshold,
      keepRecentTokens: settings.keepRecentTokens,
      tokens,
      short: !normal,
      queued: false,
      replaced: [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages].reduce(
        (sum, message) => sum + estimateTokens(message),
        0,
      ),
      controller,
      result,
      ready: false,
    };
    report(
      ctx,
      `preparing a summary at ${tokens.toLocaleString()} tokens.`,
      "Compaction: preparing…",
    );
    void result.then((summary) => {
      if (pending?.controller !== controller) return;
      if (signal.aborted || !summary?.summary.trim()) {
        pending = undefined;
        progress?.failed();
        progress = undefined;
        failed = true;
        thresholds = undefined;
        report(ctx, "preparation failed or timed out. Pi will compact normally.");
        return;
      }
      pending.ready = true;
      pending.usage = summary.usage;
      progress?.ready(summary.summary);
      stats.prepared++;
      stats.preparationMs += Date.now() - start;
      report(
        ctx,
        `summary ready in ${((Date.now() - start) / 1000).toFixed(1)}s.`,
        "Compaction: ready",
      );
    });
    return true;
  }

  function take(job: Pending, summary: CompactionResult, tokensBefore: number) {
    progress?.beforeApply();
    saved = job.replaced - Math.ceil(summary.summary.length / 4);
    pending = undefined;
    applying = { ...summary, tokensBefore };
    return applying;
  }

  pi.on("turn_end", (event, ctx) => {
    if (
      event.message.role !== "assistant" ||
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return undefined;
    const { settings, threshold, tokens } = limits(ctx);
    if (!settings.enabled) {
      if (pending || thresholds) reset(ctx);
      return undefined;
    }
    const job = pending;
    if (!job) {
      prepare(ctx);
      return undefined;
    }
    if (
      !tokens ||
      tokens >= threshold ||
      (!job.queued && (!thresholds || tokens < thresholds.apply))
    )
      return undefined;
    if (
      job.threshold !== threshold ||
      job.keepRecentTokens !== settings.keepRecentTokens ||
      job.model !== `${ctx.model?.provider}/${ctx.model?.id}` ||
      tokens - job.tokens > threshold * 0.4 ||
      event.entries.some((entry) => entry.type === "context_edit" || entry.type === "compaction") ||
      !unchangedPrefix(job.ids, ctx.sessionManager.getBranch())
    ) {
      reset(ctx);
      report(ctx, "discarded a stale test checkpoint.");
      return undefined;
    }
    return applyAtBoundary(job, ctx, tokens, event);
  });

  async function applyAtBoundary(
    job: Pending,
    ctx: ExtensionContext,
    tokens: number,
    event: TurnEndEvent,
  ) {
    if (!job.ready) report(ctx, "waiting for the summary to finish.", "Compaction: waiting…");
    const start = Date.now();
    const summary = await job.result;
    stats.waitMs += Date.now() - start;
    if (!summary || pending !== job || job.controller.signal.aborted) return undefined;
    const result = take(job, summary, tokens);
    return { entries: [...event.entries, { type: "compaction" as const, ...result }] };
  }

  const commands = [
    "status",
    "test",
    "prepare",
    "apply",
    "cancel",
    "stats",
    "cache",
    "thresholds",
    "defaults",
  ];
  pi.registerCommand("background-compaction", {
    description:
      "Inspect or test compaction: status, test, prepare, apply, cancel, stats, cache, thresholds <start> <apply>, defaults",
    getArgumentCompletions: (prefix) =>
      commands
        .filter((command) => command.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const [action, ...values] = (args.trim() || "status").split(/\s+/);
      const { settings, contextWindow, threshold, tokens } = limits(ctx);
      const notify = (message: string) =>
        ctx.ui.notify(`Background compaction: ${message}`, "info");
      if (action === "status") {
        const state = !settings.enabled
          ? "disabled"
          : applying
            ? "applying"
            : pending?.queued
              ? "queued for next turn"
              : pending?.ready
                ? "ready"
                : pending
                  ? "preparing"
                  : failed
                    ? "failed"
                    : "idle";
        notify(
          `${state} · ${tokens ?? "?"}/${contextWindow} tokens · prepare ${thresholds?.prepare ?? preparationStart(threshold)} · apply ${thresholds?.apply ?? threshold} · ${thresholds ? "one test cycle" : "defaults"}`,
        );
      } else if (action === "cache") {
        notify(cacheReport(ctx.sessionManager.getBranch(), pending?.usage));
      } else if (action === "stats") {
        notify(
          `${stats.prepared} prepared · ${stats.applied} applied · ${stats.preparationMs} ms preparing · ${stats.waitMs} ms waiting · estimated net savings: ${stats.saved} tokens`,
        );
      } else if (applying || manual) {
        notify("already applying a summary.");
      } else if (action === "cancel" || action === "defaults") {
        reset(ctx);
        notify("cleared the checkpoint and restored default thresholds.");
      } else if (!ctx.isIdle()) {
        notify("wait for the current turn to finish.");
      } else if (!settings.enabled) {
        notify("enable automatic compaction first.");
      } else if (action === "thresholds" || action === "test") {
        const parsed = parseThresholds(
          action === "test" ? ["1", "2"] : values,
          contextWindow,
          threshold,
        );
        if (!parsed) {
          notify(
            `use thresholds <start> <apply>, e.g. 2k 4k or 1% 2%. Require 0 < start < apply ≤ ${threshold}.`,
          );
          return;
        }
        reset(ctx);
        thresholds = parsed;
        notify(
          action === "test"
            ? "send a message to prepare, then another to apply."
            : `one test cycle: prepare at ${parsed.prepare}, apply at ${parsed.apply}. Send a message to advance.`,
        );
        prepare(ctx);
      } else if (action === "prepare") {
        if (pending) notify("a checkpoint is already in progress or ready.");
        else if (!prepare(ctx, true)) notify("no eligible history. Send another message first.");
      } else if (action === "apply") {
        const job = pending;
        if (!job) notify("no checkpoint. Run /background-compaction prepare first.");
        else if (job.short) {
          job.queued = true;
          notify("short history: send one more message to apply at the next turn boundary.");
        } else {
          manual = job;
          ctx.compact({
            onError: () => {
              if (manual === job) reset(ctx);
              notify("could not apply the prepared summary.");
            },
          });
        }
      } else {
        notify(`commands: ${commands.join(", ")}`);
      }
    },
  });

  pi.on("session_before_compact", async (event, ctx) => {
    const job = pending;
    if (!job) return undefined;
    const { settings, tokensBefore } = event.preparation;
    const requested = manual === job && event.reason === "manual" && !event.customInstructions;
    if (
      (!requested && event.reason !== "threshold") ||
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
      return requested ? { cancel: true } : undefined;
    }

    if (!job.ready) report(ctx, "waiting for the summary to finish.", "Compaction: waiting…");
    const start = Date.now();
    const cancel = () => job.controller.abort();
    event.signal.addEventListener("abort", cancel, { once: true });
    const summary = await job.result;
    stats.waitMs += Date.now() - start;
    event.signal.removeEventListener("abort", cancel);
    if (pending !== job || !summary || event.signal.aborted || job.controller.signal.aborted)
      return requested ? { cancel: true } : undefined;
    return { compaction: take(job, summary, tokensBefore) };
  });
}
