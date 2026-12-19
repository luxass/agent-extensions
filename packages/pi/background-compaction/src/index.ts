import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { compact, estimateTokens, SettingsManager } from "@earendil-works/pi-coding-agent";

import { cacheReport } from "./cache-report.ts";
import { cacheLifetimeMs } from "./cache-window.ts";
import {
  firstPromptTokens,
  preparationStart,
  prepareCheckpoint,
  unchangedPrefix,
} from "./checkpoint.ts";
import { idleCompaction } from "./idle-compaction.ts";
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
  idleOnly: boolean;
  usage?: CompactionResult["usage"];
}

function modelKey(ctx: ExtensionContext) {
  return `${ctx.model?.provider}/${ctx.model?.id}`;
}

function report(ctx: ExtensionContext, message: string, status?: string) {
  if (ctx.mode !== "tui") return;
  ctx.ui.setStatus("background-compaction", status);
  ctx.ui.notify(`Background compaction: ${message}`, "info");
}

export default function backgroundCompaction(pi: ExtensionAPI) {
  pi.registerFlag("background-compaction-cache", {
    type: "boolean",
    default: true,
    description: "Reuse the most recent prompt on compatible providers",
  });
  pi.registerFlag("no-background-compaction-cache", {
    type: "boolean",
    default: false,
    description: "Use Pi's standard summary prompt without replaying the latest request",
  });
  pi.registerFlag("background-compaction-idle", {
    type: "boolean",
    default: false,
    description: "Prepare summaries before large idle sessions go cold (can incur model costs)",
  });
  function idleEnabled() {
    const config = (pi.getSettings() as Record<string, unknown>).backgroundCompaction;
    return (
      pi.getFlag("background-compaction-idle") === true ||
      (typeof config === "object" && config !== null && "idle" in config && config.idle === true)
    );
  }

  const idle = idleCompaction();
  let sent: Parameters<typeof summaryStream>[1];
  let sentAt: number | undefined;
  let sentModel: string | undefined;
  let cycleStart: number | undefined;
  let failures = 0;
  let failedAnchor: string | undefined;

  pi.on("context_with_system", (event, ctx) => {
    idle.cancel();
    sentAt = Date.now();
    sentModel = modelKey(ctx);
    sent =
      pi.getFlag("no-background-compaction-cache") !== true && cacheLifetimeMs(ctx) !== 0
        ? event.messages
        : undefined;
  });
  let pending: Pending | undefined;
  let applying: CompactionResult | undefined;
  // Mark our own ctx.compact() request so a race can only cancel it, never
  // fall through to a second, paid summary during prompt submission.
  const idleRequest = "background-compaction: apply ready idle checkpoint";
  let thresholds: TestThresholds | undefined;
  let manual: Pending | undefined;
  let stats = { prepared: 0, applied: 0, preparationMs: 0, waitMs: 0, saved: 0 };
  let saved = 0;
  let progress: ReturnType<typeof startTestProgress> | undefined;

  function limits(ctx: ExtensionContext) {
    const config = pi.getSettings();
    const settings = SettingsManager.inMemory(config).getCompactionSettings(ctx.model);
    const usage = ctx.getContextUsage();
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
    const nativeThreshold = contextWindow - settings.reserveTokens;
    const reserve =
      config.compaction?.modelOverrides?.[modelKey(ctx)]?.reserveTokens ??
      config.compaction?.reserveTokens;
    // Pi can compact first on small windows. Never defer its safety threshold.
    const buffer = Math.max(Math.floor(contextWindow * 0.15), contextWindow >= 32_000 ? 16_000 : 0);
    const threshold =
      reserve === undefined ? Math.min(nativeThreshold, contextWindow - buffer) : nativeThreshold;
    return { settings, contextWindow, threshold, nativeThreshold, tokens: usage?.tokens };
  }

  function reset(ctx: ExtensionContext, keepDisplay = false) {
    idle.cancel();
    if (!keepDisplay) clearTestProgress(ctx);
    progress = undefined;

    pending?.controller.abort();
    pending = undefined;
    manual = undefined;
    thresholds = undefined;
    applying = undefined;
    failures = 0;
    failedAnchor = undefined;
    if (ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  }

  function resetTranscript(ctx: ExtensionContext) {
    sent = undefined;
    sentAt = undefined;
    sentModel = undefined;
    cycleStart = undefined;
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
    idle.cancel();
    if (pending?.idleOnly) reset(ctx);
    if (!pending && ctx.mode === "tui") ctx.ui.setStatus("background-compaction", undefined);
  });
  function finish(ctx: ExtensionContext, applied: boolean, tokensBefore: number) {
    sent = undefined;
    sentAt = undefined;
    cycleStart = undefined;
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

  function prepare(ctx: ExtensionContext, force = false, idleExpires?: number) {
    const model = ctx.model;
    const { settings, threshold, nativeThreshold, tokens } = limits(ctx);
    if (!model || !tokens || !settings.enabled || tokens >= nativeThreshold || pending || applying)
      return false;
    const testing = force || !!thresholds;
    const automatic = !testing && !idleExpires;
    if (!force && failures >= 2) return false;
    if (automatic && tokens < preparationStart(threshold)) return false;
    if (!force && thresholds && tokens < thresholds.prepare) return false;
    if (sentModel && sentModel !== modelKey(ctx)) return false;
    const lifetime = cacheLifetimeMs(ctx);
    const start = Date.now();
    const expires = idleExpires ?? (sentAt ?? start) + (lifetime ?? 300_000);
    const warm = lifetime !== 0 && start <= expires - 30_000;
    if (!warm && !testing && lifetime !== 0) return false;

    const branch = ctx.sessionManager.getBranch();
    cycleStart ??= firstPromptTokens(branch, modelKey(ctx));
    if (automatic && tokens < preparationStart(threshold, cycleStart)) return false;
    const last = branch.findLast(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    const anchor =
      last?.type === "message" && last.message.role === "assistant" ? last.message : undefined;
    const anchorId = last?.id ?? branch.at(-1)?.id;
    if (!force && failedAnchor && failedAnchor === anchorId) return false;
    if (
      anchor &&
      (`${anchor.provider}/${anchor.model}` !== modelKey(ctx) ||
        anchor.stopReason === "aborted" ||
        anchor.stopReason === "error")
    )
      return false;
    const measured = anchor?.usage
      ? anchor.usage.input + anchor.usage.cacheRead + anchor.usage.cacheWrite
      : 0;
    const normal = prepareCheckpoint(
      branch,
      settings,
      tokens,
      automatic && measured > 0 ? last?.id : undefined,
    );
    // Small test sessions often have less conversation than Pi's 20k retained tail.
    const preparation =
      normal ??
      (testing
        ? prepareCheckpoint(branch, { ...settings, keepRecentTokens: 1 }, tokens)
        : undefined);
    if (!preparation) return false;
    const covered = automatic && measured > 0 ? measured : tokens;
    if (tokens - covered > threshold * 0.4) return false;
    const controller = new AbortController();
    const { signal } = controller;
    if ((force || thresholds) && ctx.mode === "tui") {
      progress = startTestProgress(
        ctx,
        thresholds?.apply ?? threshold,
        preparation.firstKeptEntryId,
      );
    }
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const aborted = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    const recent = warm ? sent : undefined;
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
      tokens: covered,
      idleOnly: !!idleExpires,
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
      if (
        signal.aborted ||
        !summary ||
        !/^## (Goal|Original Request|Progress|Next Steps|Critical Context)\s*$/m.test(
          summary.summary,
        )
      ) {
        pending = undefined;
        progress?.failed();
        progress = undefined;
        failures++;
        failedAnchor = anchorId;
        thresholds = undefined;
        report(
          ctx,
          failures >= 2
            ? "two failed attempts. Pi will compact normally."
            : "preparation failed. A later turn can retry.",
        );
        return;
      }
      failedAnchor = undefined;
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

  function valid(
    job: Pending,
    ctx: ExtensionContext,
    tokens: number,
    branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>,
  ) {
    const { settings, threshold } = limits(ctx);
    return (
      settings.enabled &&
      job.model === modelKey(ctx) &&
      job.threshold === threshold &&
      job.keepRecentTokens === settings.keepRecentTokens &&
      tokens - job.tokens <= threshold * 0.4 &&
      unchangedPrefix(job.ids, branch)
    );
  }

  pi.on("agent_settled", (_, ctx) => {
    if (
      !idleEnabled() ||
      sentAt === undefined ||
      thresholds ||
      manual ||
      applying ||
      !limits(ctx).settings.enabled
    )
      return;
    idle.schedule(ctx, sentAt, (expires) => {
      if (!pending && !thresholds && !manual && !applying) prepare(ctx, false, expires);
    });
  });

  // Input is the last idle point before Pi starts the next run. Only wait
  // for persistence of an already finished result, never for a model request.
  pi.on("input", async (event, ctx) => {
    if (event.streamingBehavior || event.text.startsWith("/")) return;
    const due = idle.resume(ctx);
    const job = pending;
    if (!job || manual || applying) return;
    const { tokens } = limits(ctx);
    if (
      !due ||
      !job.ready ||
      job.short ||
      !tokens ||
      !valid(job, ctx, tokens, ctx.sessionManager.getBranch())
    ) {
      if (job.idleOnly) reset(ctx);
      return;
    }
    manual = job;
    await new Promise<void>((resolve) => {
      ctx.compact({
        customInstructions: idleRequest,
        onComplete: () => resolve(),
        onError: () => {
          if (manual === job) reset(ctx);
          resolve();
        },
      });
    });
  });

  pi.on("turn_end", (event, ctx) => {
    if (
      event.message.role !== "assistant" ||
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return undefined;
    const { settings, threshold, nativeThreshold, tokens } = limits(ctx);
    if (!settings.enabled) {
      if (pending || thresholds) reset(ctx);
      return undefined;
    }
    if (
      event.entries.some((entry) => entry.type === "context_edit" || entry.type === "compaction")
    ) {
      resetTranscript(ctx);
      return undefined;
    }
    if (!tokens || applying || manual) return undefined;
    cycleStart ??= firstPromptTokens(ctx.sessionManager.getBranch(), modelKey(ctx));
    if (pending && !valid(pending, ctx, tokens, ctx.sessionManager.getBranch())) {
      pending.controller.abort();
      pending = undefined;
      progress?.failed();
      progress = undefined;
      report(ctx, "discarded a stale checkpoint.");
    }
    // Pi owns its native threshold. Below it, apply at turn_end even if a
    // large tool result crossed both the preparation and application marks.
    if (tokens >= nativeThreshold) return undefined;
    if (!pending) {
      prepare(ctx);
      if (tokens < threshold) return undefined;
    }
    const job = pending;
    if (!job || (!job.queued && tokens < (thresholds?.apply ?? threshold))) return undefined;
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
                  : failures >= 2
                    ? "failed"
                    : "idle";
        notify(
          `${state} · ${tokens ?? "?"}/${contextWindow} tokens · prepare ${thresholds?.prepare ?? preparationStart(threshold, cycleStart ?? firstPromptTokens(ctx.sessionManager.getBranch(), modelKey(ctx)))} · apply ${thresholds?.apply ?? threshold} · ${thresholds ? "one test cycle" : "defaults"} · idle compaction ${idleEnabled() && settings.enabled ? "on" : "off"}`,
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
    const idleApply = event.reason === "manual" && event.customInstructions === idleRequest;
    if (idleApply && (!job?.ready || manual !== job)) return { cancel: true };
    if (!job) return undefined;
    const { settings, tokensBefore } = event.preparation;
    const requested =
      manual === job && event.reason === "manual" && (!event.customInstructions || idleApply);
    if (
      (!requested && event.reason !== "threshold") ||
      (event.customInstructions && !idleApply) ||
      !settings.enabled ||
      event.signal.aborted ||
      !ctx.model ||
      job.keepRecentTokens !== settings.keepRecentTokens ||
      !valid(job, ctx, tokensBefore, event.branchEntries)
    ) {
      reset(ctx);
      report(
        ctx,
        requested
          ? "discarded the checkpoint."
          : "discarded the checkpoint. Pi will compact normally.",
      );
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
