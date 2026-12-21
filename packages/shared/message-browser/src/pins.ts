/** Pin state belongs to a session entry, not an individual match inside it. */
export interface SessionPins {
  readonly ids: ReadonlySet<string>;
  /** Persist the change and update ids before returning. */
  toggle(entryId: string): void;
}

const PIN_CHANNEL = "luxass:session-pins:v1";

type PinProvider = (sessionId: string) => SessionPins | undefined;

interface BrowserEvents {
  on(channel: string, handler: (data: unknown) => void): () => void;
  emit(channel: string, data: unknown): void;
}

/** Pi removes extension-owned subscriptions on reload. */
export function provideSessionPins(events: Pick<BrowserEvents, "on">, provider: PinProvider) {
  return events.on(PIN_CHANNEL, (receive) => {
    if (typeof receive !== "function") return;
    const reply = receive as (api: PinProvider) => void;
    reply(provider);
  });
}

/** Discover at picker open, after both extensions have had a chance to register. */
export function requestSessionPins(events: Pick<BrowserEvents, "emit">, sessionId: string) {
  let provider: PinProvider | undefined;
  events.emit(PIN_CHANNEL, (available: PinProvider) => {
    if (typeof available === "function") provider = available;
  });
  return provider?.(sessionId);
}
