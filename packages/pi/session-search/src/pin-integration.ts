import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** A star applies to the whole session entry, including every matching tool call. */
export interface SessionPins {
  readonly ids: ReadonlySet<string>;
  toggle(entryId: string): void;
}

type PinProvider = (sessionId: string) => SessionPins | undefined;

/** Discover Message Pins when the picker opens, regardless of extension load order. */
export function requestSessionPins(events: ExtensionAPI["events"], sessionId: string) {
  let provider: PinProvider | undefined;
  events.emit("luxass:session-pins:v1", (available: PinProvider) => {
    if (typeof available === "function") provider = available;
  });
  return provider?.(sessionId);
}
