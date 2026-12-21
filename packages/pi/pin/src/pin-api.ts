import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { PIN_ENTRY, pinMessages, sessionPinChanges } from "./pin-messages.ts";

interface SessionPins {
  readonly ids: ReadonlySet<string>;
  toggle(entryId: string): void;
}

type PinProvider = (sessionId: string) => SessionPins | undefined;

/** Expose pins for the active session only. Pi removes the listener on reload. */
export function registerPinApi(
  pi: ExtensionAPI,
  updateStatus: (ctx: ExtensionContext, count?: number) => void,
) {
  let active: ExtensionContext | undefined;
  pi.on("session_start", (_event, ctx) => {
    active = ctx;
    updateStatus(ctx);
  });
  pi.on("session_shutdown", () => {
    active = undefined;
  });

  const forSession: PinProvider = (sessionId) => {
    const ctx = active;
    if (!ctx || ctx.sessionManager.getSessionId() !== sessionId) return undefined;
    const ids = new Set(sessionPinChanges(ctx.sessionManager.getEntries()).keys());
    return {
      ids,
      toggle(entryId) {
        if (ctx !== active || ctx.sessionManager.getSessionId() !== sessionId)
          throw new Error("Cannot change a pin after switching sessions.");
        const entry = ctx.sessionManager.getEntry(entryId);
        if (!entry || !pinMessages([entry]).length) throw new Error("Cannot pin this message.");
        const pinned = !ids.has(entryId);
        pi.appendEntry(PIN_ENTRY, { targetId: entryId, pinned });
        if (pinned) ids.add(entryId);
        else ids.delete(entryId);
        updateStatus(ctx, ids.size);
      },
    };
  };

  pi.events.on("luxass:session-pins:v1", (receive) => {
    if (typeof receive !== "function") return;
    const reply = receive as (provider: PinProvider) => void;
    reply(forSession);
  });
}
