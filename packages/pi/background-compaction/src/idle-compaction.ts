import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { cacheLifetimeMs, idleAnchor, idleWindow } from "./cache-window.ts";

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
