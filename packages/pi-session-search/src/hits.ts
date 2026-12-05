/**
 * The search result shape shared by both scopes, and the helper that cuts a
 * long text down to the part around the match.
 *
 * Loaded by the index worker, which strips types itself: type annotations only, and no Pi packages.
 */

import { firstMatchIndex } from "./query.ts";
import type { ItemKind } from "./searchable-text.ts";

/** One verified match, ready for the picker. */
export interface SearchHit {
  /** Absolute session file path. Undefined for an unsaved current session. */
  sessionFile: string | undefined;
  sessionId: string;
  /** Session name from /name, if any. */
  sessionName?: string;
  /** Working directory recorded in the session header. */
  cwd: string;
  entryId: string;
  part: number;
  kind: ItemKind;
  toolName?: string;
  timestamp: number;
  /** True when the entry is on the branch pi opens for that session. */
  onActiveBranch: boolean;
  /** Text shown in the preview: the item text, or the window around the match. */
  text: string;
  /** True when `text` starts after the beginning of the item text. */
  clippedStart: boolean;
  /** True when `text` stops before the end of the item text. */
  clippedEnd: boolean;
  /** True when the hit came from the fuzzy fallback instead of literal terms. */
  fuzzy: boolean;
}

/** How much text around the first match the preview keeps. */
export const PREVIEW_WINDOW_CHARS = 6000;

export interface TextWindow {
  text: string;
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * Keeps at most `size` characters, starting a little before the first match,
 * so huge tool outputs stay cheap to send, wrap, and render.
 */
export function windowAroundMatch(
  text: string,
  patterns: RegExp[],
  size = PREVIEW_WINDOW_CHARS,
): TextWindow {
  if (text.length <= size) {
    return { text, clippedStart: false, clippedEnd: false };
  }
  const matchAt = firstMatchIndex(text, patterns);
  let start = Math.max(0, matchAt - Math.floor(size / 4));
  start = Math.min(start, text.length - size);
  // Start on a line boundary when one is close, so the preview does not open mid-line.
  const lineStart = text.lastIndexOf("\n", matchAt);
  if (lineStart >= start - 200 && lineStart < matchAt && lineStart >= 0) {
    start = Math.max(0, Math.min(lineStart + 1, text.length - size));
  }
  const end = Math.min(text.length, start + size);
  return {
    text: text.slice(start, end),
    clippedStart: start > 0,
    clippedEnd: end < text.length,
  };
}

/** Stable identity of a hit, used to keep the selection when results refresh. */
export function hitKey(hit: SearchHit): string {
  return `${hit.sessionFile ?? hit.sessionId}#${hit.entryId}#${hit.part}`;
}
