import type { ExtensionAPI, ExtensionContext, TurnEndEvent } from "@earendil-works/pi-coding-agent";

import { createBackgroundCompaction } from "./compaction.ts";

// A cold return may only use a ready checkpoint, never start a paid fallback.
const idleRequest = "background-compaction: apply ready idle checkpoint";

export default function backgroundCompaction(pi: ExtensionAPI) {
  const compaction = createBackgroundCompaction(pi, (ctx, status) => {
    if (ctx.mode === "tui") ctx.ui.setStatus("background-compaction", status);
  });

  const reset = (_event: unknown, ctx: ExtensionContext) => compaction.reset(ctx);
  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);
  pi.on("session_tree", reset);
  pi.on("model_select", reset);
  pi.on("thinking_level_select", reset);
  pi.on("session_compact_failed", reset);

  pi.on("context_with_system", (event, ctx) => compaction.capture(ctx, event.messages));
  pi.on("before_provider_request", (event) => compaction.captureRetention(event.payload));
  pi.on("before_agent_start", (_, ctx) => compaction.cancelIdle(ctx));
  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted) compaction.cancelIdle(ctx);
    else compaction.settled(ctx);
  });
  pi.on("input", async (event, ctx) => {
    if (event.streamingBehavior || event.text.startsWith("/") || !compaction.resume(ctx)) return;
    await new Promise<void>((resolve) => {
      ctx.compact({
        customInstructions: idleRequest,
        onComplete: () => resolve(),
        onError: () => {
          compaction.reset(ctx);
          resolve();
        },
      });
    });
  });

  pi.on("turn_end", (event, ctx) => {
    // Pi checks for recoverable truncation after committing turn-end drafts.
    // A compaction here would prevent Pi from omitting and retrying the reply.
    if (event.message.role === "assistant" && event.message.stopReason === "length") {
      compaction.reset(ctx);
      return undefined;
    }
    if (
      event.message.role !== "assistant" ||
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return undefined;
    const limits = compaction.schedule(ctx);
    const { settings, threshold, tokens, nativeThreshold } = limits;
    if (
      !settings.enabled ||
      event.entries.some((entry) => entry.type === "context_edit" || entry.type === "compaction")
    ) {
      compaction.reset(ctx);
      return undefined;
    }
    // Pi owns its native threshold. Below it a turn can cross both marks at once.
    if (!tokens || tokens >= nativeThreshold) return undefined;
    compaction.precompute(ctx, limits);
    return tokens >= threshold ? applyAtBoundary(ctx, tokens, event.entries) : undefined;
  });

  async function applyAtBoundary(
    ctx: ExtensionContext,
    tokens: number,
    entries: TurnEndEvent["entries"],
  ) {
    const summary = await compaction.compact(
      ctx,
      tokens,
      ctx.sessionManager.getBranch(),
      ctx.signal,
    );
    if (summary) return { entries: [...entries, { type: "compaction" as const, ...summary }] };
    return undefined;
  }

  pi.on("session_before_compact", async (event, ctx) => {
    const idle = event.reason === "manual" && event.customInstructions === idleRequest;
    if (idle && compaction.phase !== "ready") return { cancel: true };
    const { settings, tokensBefore } = event.preparation;
    if (
      (!idle && (event.reason !== "threshold" || event.customInstructions)) ||
      !settings.enabled ||
      settings.keepRecentTokens !== compaction.schedule(ctx).settings.keepRecentTokens
    ) {
      compaction.reset(ctx);
      return idle ? { cancel: true } : undefined;
    }
    const result = await compaction.compact(ctx, tokensBefore, event.branchEntries, event.signal);
    if (result) return { compaction: result };
    return idle ? { cancel: true } : undefined;
  });

  pi.on("session_compact", (event, ctx) => {
    if (event.fromExtension && compaction.phase === "applying")
      compaction.confirm(ctx, event.compactionEntry);
    else compaction.reset(ctx);
  });
  pi.on("turn_start", (_, ctx) => compaction.confirm(ctx));
  pi.on("agent_end", (_, ctx) => compaction.confirm(ctx));

  pi.registerCommand("background-compaction", {
    description: "Show background compaction status and thresholds",
    async handler(_args, ctx) {
      const { settings, tokens, contextWindow, start, threshold, idleEnabled } =
        compaction.schedule(ctx);
      ctx.ui.notify(
        `Background compaction: ${settings.enabled ? compaction.phase : "disabled"} · ${tokens ?? "?"}/${contextWindow} tokens · prepare ${start} · apply ${threshold} · idle compaction ${idleEnabled ? "on" : "off"}${settings.enabled ? compaction.diagnostics : ""}`,
        "info",
      );
    },
  });
}
