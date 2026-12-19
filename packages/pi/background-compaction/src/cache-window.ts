import { basename, dirname } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const minute = 60_000;
const contextChanges = new Set([
  "message",
  "custom_message",
  "compaction",
  "branch_summary",
  "context_edit",
]);

export function cacheLifetimeMs(ctx: ExtensionContext): number | undefined {
  // Pi defaults to short. Treat an explicit opt-out as disabled, not an unknown TTL.
  const retention = process.env.PI_CACHE_RETENTION;
  if (retention === "none") return 0;
  const seconds = ctx.model?.promptCache?.[retention === "long" ? "long" : "short"];
  return seconds === undefined ? undefined : seconds * 1000;
}

export function idleWindow(
  lifetimeMs: number | undefined,
  requestStarted: number,
  now: number,
): { start: number; expires: number } | undefined {
  const lifetime = lifetimeMs ?? 60 * minute;
  if (lifetime < 30 * minute) return undefined;

  const origin = lifetimeMs === undefined ? now : requestStarted;
  const expires = origin + lifetime;
  const start = Math.max(now, origin + lifetime * 0.9);
  if (!Number.isFinite(expires) || !Number.isFinite(start) || expires - start < 30_000)
    return undefined;
  return { start, expires };
}

// Pi has no job registry. Mirror pi-subagents' session-wide, last-record-per-agent state.
function hasActiveSubagents({ sessionManager }: ExtensionContext): boolean {
  const sessionId = sessionManager.getSessionId();
  const active = new Set<string>();
  for (const entry of sessionManager.getEntries()) {
    if (entry.type !== "custom" || entry.customType !== "subagents-record") continue;
    const record = entry.data as { sessionId: string; id: string; status: string } | undefined;
    if (record?.sessionId !== sessionId) continue;
    if (["queued", "running", "stopping"].includes(record.status)) active.add(record.id);
    else active.delete(record.id);
  }
  return active.size > 0;
}

export function idleAnchor(ctx: ExtensionContext): string | undefined {
  const { model, sessionManager } = ctx;
  if (!model || ctx.hasPendingMessages()) return undefined;
  // A child of an in-memory session has no parent file, but still lives in subagents/<id>.
  if (
    sessionManager.getHeader()?.parentSession ||
    basename(dirname(sessionManager.getSessionDir())) === "subagents"
  )
    return undefined;

  const entry = sessionManager.getBranch().findLast((item) => contextChanges.has(item.type));
  if (entry?.type !== "message" || entry.message.role !== "assistant") return undefined;
  const message = entry.message;
  if (
    message.stopReason !== "stop" ||
    message.errorMessage ||
    message.content?.some((part) => part.type === "toolCall") ||
    message.provider !== model.provider ||
    message.model !== model.id ||
    !message.usage
  )
    return undefined;

  const { input, cacheRead, cacheWrite } = message.usage;
  if (![input, cacheRead, cacheWrite].every((count) => Number.isSafeInteger(count) && count >= 0))
    return undefined;
  if (input + cacheRead + cacheWrite < 200_000 || hasActiveSubagents(ctx)) return undefined;
  return entry.id;
}
