import type {
  CompactionResult,
  ContextWithSystemEvent,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { cacheLifetimeMs, canPrepareWhileWarm, requestCacheLifetimeMs } from "./cache-window.ts";
import type { Checkpoint } from "./checkpoint.ts";
import { createCheckpoint, validCheckpoint } from "./checkpoint.ts";
import { idleCompaction } from "./idle-compaction.ts";
import { compactionSchedule, firstPromptTokens, modelKey, preparationStart } from "./scheduling.ts";
import { withSubagentSnapshot } from "./subagent-snapshot.ts";
import { startSummary } from "./summary.ts";

type Held = { checkpoint: Checkpoint; request: ReturnType<typeof startSummary> };
type State =
  | { phase: "idle" }
  | ({ phase: "preparing" | "ready" } & Held)
  | { phase: "applying"; summary: CompactionResult };

interface Prompt {
  model: string;
  started: number;
  lifetime?: number;
  messages?: ContextWithSystemEvent["messages"];
}

export function createBackgroundCompaction(
  pi: ExtensionAPI,
  show: (ctx: ExtensionContext, status?: string) => void,
) {
  const idle = idleCompaction();
  let state: State = { phase: "idle" };
  let prompt: Prompt | undefined;
  let failures = 0;
  let failedAnchor: string | undefined;
  let cycleStart: number | undefined;

  function discard(ctx: ExtensionContext) {
    if ("request" in state) state.request.cancel();
    state = { phase: "idle" };
    show(ctx);
  }

  function reset(ctx: ExtensionContext) {
    idle.cancel();
    discard(ctx);
    prompt = undefined;
    failures = 0;
    failedAnchor = undefined;
    cycleStart = undefined;
  }

  function capture(ctx: ExtensionContext, messages: ContextWithSystemEvent["messages"]) {
    idle.cancel();
    prompt = {
      model: modelKey(ctx),
      started: Date.now(),
      messages: cacheLifetimeMs(ctx) === 0 ? undefined : messages,
    };
  }

  function captureRetention(payload: unknown) {
    if (prompt) prompt.lifetime = requestCacheLifetimeMs(payload);
  }

  function lifetimeFor(ctx: ExtensionContext) {
    const fallback = cacheLifetimeMs(ctx);
    return fallback === 0 ? 0 : (prompt?.lifetime ?? fallback);
  }

  function schedule(ctx: ExtensionContext) {
    const limits = compactionSchedule(pi, ctx);
    // A status query before the first reply must not lock in a zero baseline.
    if (!cycleStart) cycleStart = firstPromptTokens(ctx.sessionManager.getBranch(), modelKey(ctx));
    return { ...limits, start: preparationStart(limits.threshold, cycleStart) };
  }

  function precompute(
    ctx: ExtensionContext,
    limits: ReturnType<typeof schedule>,
    idleExpiry?: number,
  ) {
    const { tokens, settings, start, nativeThreshold } = limits;
    if (
      !tokens ||
      !ctx.model ||
      !settings.enabled ||
      tokens >= nativeThreshold ||
      state.phase === "applying"
    )
      return;
    const due = idleExpiry === undefined ? tokens >= start : limits.idleEnabled;
    if (!due && state.phase === "idle") return;
    const branch = ctx.sessionManager.getBranch();
    const model = modelKey(ctx);
    if ("checkpoint" in state) {
      if (validCheckpoint(state.checkpoint, branch, model, limits, tokens)) return;
      discard(ctx);
    }
    const lifetime = lifetimeFor(ctx);
    if (
      !due ||
      failures >= 2 ||
      (prompt && prompt.model !== model) ||
      !canPrepareWhileWarm(lifetime, prompt?.started ?? Date.now(), idleExpiry)
    )
      return;
    const snapshot = createCheckpoint(branch, model, limits, tokens, idleExpiry !== undefined);
    if (!snapshot || (failedAnchor && failedAnchor === snapshot.anchorId)) return;

    const { checkpoint, preparation, anchorId } = snapshot;
    const request = startSummary(
      pi,
      ctx,
      branch,
      preparation,
      lifetime === 0 ? undefined : prompt?.messages,
    );
    state = { phase: "preparing", checkpoint, request };
    show(ctx, "Compaction: preparing…");
    void request.result.then((summary) => {
      if (state.phase !== "preparing" || state.request !== request) return;
      if (!summary) {
        failures++;
        failedAnchor = anchorId;
        discard(ctx);
        return;
      }
      state = { phase: "ready", checkpoint, request };
      show(ctx, "Compaction: ready");
    });
  }

  async function compact(
    ctx: ExtensionContext,
    tokens: number,
    branch: SessionEntry[],
    signal?: AbortSignal,
  ) {
    if (!("checkpoint" in state)) return undefined;
    const { checkpoint, request } = state;
    // The branch or model can change while a summary is in flight.
    const usable = (entries: SessionEntry[]) =>
      !signal?.aborted &&
      validCheckpoint(checkpoint, entries, modelKey(ctx), compactionSchedule(pi, ctx), tokens);
    if (!usable(branch)) {
      discard(ctx);
      return undefined;
    }
    if (state.phase === "preparing") show(ctx, "Compaction: waiting…");
    signal?.addEventListener("abort", request.cancel, { once: true });
    const result = await request.result;
    signal?.removeEventListener("abort", request.cancel);
    if (!result || !("request" in state) || state.request !== request) return undefined;
    const current = ctx.sessionManager.getBranch();
    if (!usable(current)) {
      discard(ctx);
      return undefined;
    }
    const summary = {
      ...result,
      summary: withSubagentSnapshot(result.summary, ctx.sessionManager, current),
      tokensBefore: tokens,
    };
    state = { phase: "applying", summary };
    return summary;
  }

  // Pi does not emit session_compact for turn-end drafts. Only report a
  // successful application after the actual branch contains our checkpoint.
  function confirm(ctx: ExtensionContext, entry?: CompactionResult) {
    if (state.phase !== "applying") return;
    const expected = state.summary;
    const saved =
      entry ?? ctx.sessionManager.getBranch().findLast((item) => item.type === "compaction");
    reset(ctx);
    if (saved?.summary === expected.summary && saved.firstKeptEntryId === expected.firstKeptEntryId)
      show(ctx, "✓ Background summary applied");
  }

  function settled(ctx: ExtensionContext) {
    if (prompt && compactionSchedule(pi, ctx).idleEnabled)
      idle.schedule(ctx, prompt.started, lifetimeFor(ctx), (expires) =>
        precompute(ctx, schedule(ctx), expires),
      );
  }

  function cancelIdle(ctx: ExtensionContext) {
    idle.cancel();
    if ("checkpoint" in state && state.checkpoint.idle) discard(ctx);
    if (state.phase === "idle") show(ctx);
  }

  function resume(ctx: ExtensionContext) {
    if (idle.resume(ctx) && state.phase === "ready") {
      const limits = compactionSchedule(pi, ctx);
      if (
        limits.idleEnabled &&
        limits.tokens &&
        validCheckpoint(
          state.checkpoint,
          ctx.sessionManager.getBranch(),
          modelKey(ctx),
          limits,
          limits.tokens,
        )
      )
        return true;
    }
    cancelIdle(ctx);
    return false;
  }

  return {
    capture,
    captureRetention,
    schedule,
    precompute,
    compact,
    confirm,
    reset,
    settled,
    resume,
    cancelIdle,
    get phase() {
      return state.phase;
    },
  };
}
