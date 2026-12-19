import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const minute = 60_000;

export function cacheLifetimeMs(ctx: ExtensionContext): number | undefined {
  // Pi defaults to short. Treat an explicit opt-out as disabled, not an unknown TTL.
  const retention = process.env.PI_CACHE_RETENTION;
  if (retention === "none") return 0;
  const seconds = ctx.model?.promptCache?.[retention === "long" ? "long" : "short"];
  return seconds === undefined ? undefined : seconds * 1000;
}

// Read only documented cache metadata. Never search message text or tool
// results for TTLs, or retain the provider payload after this hook returns.
export function requestCacheLifetimeMs(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const request = payload as Record<string, unknown>;
  const options = request.prompt_cache_options as { mode?: unknown; ttl?: unknown } | undefined;
  if (options?.mode === "explicit") return 0;
  if (options?.ttl === "30m") return 30 * minute;
  if (request.prompt_cache_retention === "24h") return 24 * 60 * minute;

  function ephemeral(block: unknown) {
    if (!block || typeof block !== "object" || !("cache_control" in block)) return undefined;
    const control = block.cache_control as { type?: unknown; ttl?: unknown } | undefined;
    if (control?.type !== "ephemeral") return undefined;
    if (control.ttl === "1h") return 60 * minute;
    if (control.ttl === undefined || control.ttl === "5m") return 5 * minute;
    return undefined;
  }

  function lastMarker(blocks: unknown) {
    if (!Array.isArray(blocks)) return undefined;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const ttl = ephemeral(blocks[i]);
      if (ttl !== undefined) return ttl;
    }
    return undefined;
  }

  // The last marked block controls reuse of the longest matching prefix.
  const messages = Array.isArray(request.messages) ? request.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { content?: unknown } | null;
    const ttl = lastMarker(message?.content);
    if (ttl !== undefined) return ttl;
  }
  return lastMarker(request.system) ?? lastMarker(request.tools) ?? ephemeral(request);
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
