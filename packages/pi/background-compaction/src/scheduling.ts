import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionProjection, SettingsManager } from "@earendil-works/pi-coding-agent";

export function modelKey(ctx: ExtensionContext) {
  return `${ctx.model?.provider}/${ctx.model?.id}`;
}

export function preparationStart(threshold: number, cycleStart = 0) {
  const remaining = Math.max(0, threshold - cycleStart);
  return Math.ceil(threshold - Math.min(60_000, remaining / 2));
}

export function firstPromptTokens(branch: SessionEntry[], model: string) {
  const start = branch.findLastIndex((entry) => entry.type === "compaction");
  const { messages } = buildSessionProjection(branch.slice(start + 1));
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const { provider, model: id, stopReason, usage } = message;
    if (`${provider}/${id}` !== model || stopReason === "aborted" || stopReason === "error")
      continue;
    const input = usage.input + usage.cacheRead + usage.cacheWrite;
    if (input > 0) return input;
  }
  return 0;
}

export function compactionSchedule(pi: ExtensionAPI, ctx: ExtensionContext) {
  const config = pi.getSettings();
  const settings = SettingsManager.inMemory(config).getCompactionSettings(ctx.model);
  const usage = ctx.getContextUsage();
  const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
  const nativeThreshold = contextWindow - settings.reserveTokens;
  const overrides = config.compaction?.modelOverrides?.[modelKey(ctx)];
  const reserve = overrides?.reserveTokens ?? config.compaction?.reserveTokens;
  // Never postpone Pi's own safety threshold, even on small models.
  const buffer = Math.max(Math.floor(contextWindow * 0.15), contextWindow >= 32_000 ? 16_000 : 0);
  const threshold =
    reserve === undefined ? Math.min(nativeThreshold, contextWindow - buffer) : nativeThreshold;
  const idle = (config as Record<string, unknown>).backgroundCompaction;
  const idleEnabled =
    settings.enabled &&
    typeof idle === "object" &&
    idle !== null &&
    "idle" in idle &&
    idle.idle === true;
  return {
    settings,
    contextWindow,
    threshold,
    nativeThreshold,
    tokens: usage?.tokens,
    idleEnabled,
  };
}

export type Schedule = ReturnType<typeof compactionSchedule>;
