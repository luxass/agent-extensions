import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const minute = 60_000;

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

export function canPrepareWhileWarm(
  lifetime: number | undefined,
  started: number,
  idleExpiry?: number,
) {
  // With caching disabled Pi can still summarize using its standard prompt.
  if (lifetime === 0) return idleExpiry === undefined;
  const expires = idleExpiry ?? started + (lifetime ?? 5 * minute);
  return Date.now() <= expires - 30_000;
}
