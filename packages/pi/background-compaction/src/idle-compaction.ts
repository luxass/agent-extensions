import { basename, dirname } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { cacheLifetimeMs, idleWindow } from "./cache-window.ts";

const contextChanges = new Set([
  "message",
  "custom_message",
  "compaction",
  "branch_summary",
  "context_edit",
]);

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

// The deadline belongs to the last foreground prompt, not to the subsequent
// summary request (which might refresh the provider's cache).
export function idleCompaction() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let window: { id: string; expires: number } | undefined;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    window = undefined;
  }

  function schedule(ctx: ExtensionContext, started: number, prepare: (expires: number) => void) {
    cancel();
    const now = Date.now();
    const interval = idleWindow(cacheLifetimeMs(ctx), started, now);
    if (!interval) return;
    const id = idleAnchor(ctx);
    if (!id) return;
    const scheduled = { id, expires: interval.expires };
    window = scheduled;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (
          window !== scheduled ||
          Date.now() > scheduled.expires - 30_000 ||
          !ctx.isIdle() ||
          idleAnchor(ctx) !== id
        )
          return;
        prepare(scheduled.expires);
      },
      Math.max(0, interval.start - now),
    );
    timer.unref?.();
  }

  function resume(ctx: ExtensionContext) {
    const held = window;
    cancel();
    return !!held && Date.now() >= held.expires && ctx.isIdle() && idleAnchor(ctx) === held.id;
  }

  return { cancel, schedule, resume };
}
