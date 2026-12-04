/**
 * Scrolls pi's fullscreen transcript to a message.
 *
 * pi has no public API for this, so this module reads pi-tui internals: the
 * fullscreen renderer's last layout (`currentLayout`), its primary scroll view,
 * and the rendered transcript rows. Every step is feature-detected and nothing
 * here throws. When anything is missing, callers get "unsupported" and fall
 * back to closing the picker with a notice. Keep all internal access here.
 */

import { stripTerminalSequences, type TUI } from "@earendil-works/pi-tui";

export type RevealOutcome = "revealed" | "not-found" | "unsupported";

export interface RevealTarget {
  /** Texts to look for, best first. Each is tried until one is found. */
  needles: string[];
  /** Which occurrence of the needle to use (0-based), when it appears more than once. */
  occurrence: number;
}

/** Rows kept above the message after scrolling, so its start is easy to see. */
const ROWS_ABOVE = 2;
/** Attempts to find the message while pi re-renders after a switch. */
const ATTEMPTS = 12;
const ATTEMPT_DELAY_MS = 50;

interface ScrollViewLike {
  scrollTo(row: number, options?: { disableFollow?: boolean }): void;
}

interface TranscriptRows {
  scrollView: ScrollViewLike;
  rows: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Finds the layout box that renders `scrollView` and returns its content rows. */
function findScrollRows(box: unknown, scrollView: unknown, depth = 0): readonly string[] | undefined {
  if (!isRecord(box) || depth > 64) {
    return undefined;
  }
  if (box.scrollView === scrollView && Array.isArray(box.scrollContentLines)) {
    return box.scrollContentLines.every((row) => typeof row === "string") ? (box.scrollContentLines as string[]) : undefined;
  }
  if (!Array.isArray(box.children)) {
    return undefined;
  }
  for (const child of box.children) {
    const rows = findScrollRows(child, scrollView, depth + 1);
    if (rows !== undefined) {
      return rows;
    }
  }
  return undefined;
}

/** Reads the transcript rows of the fullscreen renderer, or undefined when not available. */
function readTranscript(tui: TUI): TranscriptRows | undefined {
  try {
    if (tui.mode !== "fullscreen") {
      return undefined;
    }
    const layout: unknown = (tui as unknown as Record<string, unknown>).currentLayout;
    if (!isRecord(layout)) {
      return undefined;
    }
    const scrollView = layout.primaryScrollView;
    if (!isRecord(scrollView) || typeof scrollView.scrollTo !== "function") {
      return undefined;
    }
    const rows = findScrollRows(layout.root, scrollView);
    if (rows === undefined) {
      return undefined;
    }
    return { scrollView: scrollView as unknown as ScrollViewLike, rows };
  } catch {
    return undefined;
  }
}

/** True when this pi build exposes what revealInTranscript needs. */
export function canRevealInTranscript(tui: TUI | undefined): boolean {
  return tui !== undefined && readTranscript(tui) !== undefined;
}

/**
 * Normalizes text for comparing source messages with rendered rows: no
 * escapes, no Markdown markers, single spaces, lowercase.
 */
export function normalizeForComparison(text: string): string {
  return stripTerminalSequences(text)
    .replace(/[`*_#>|~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/** Counts how often `needle` occurs in `haystack`, both already normalized. */
export function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") {
    return 0;
  }
  let count = 0;
  let from = haystack.indexOf(needle);
  while (from >= 0) {
    count += 1;
    from = haystack.indexOf(needle, from + needle.length);
  }
  return count;
}

/** Returns the transcript row where the chosen occurrence of a needle starts. */
export function locateRow(rows: readonly string[], needle: string, occurrence: number): number | undefined {
  const target = normalizeForComparison(needle);
  if (target === "") {
    return undefined;
  }
  const rowStarts: number[] = [];
  let joined = "";
  for (const row of rows) {
    rowStarts.push(joined.length);
    const normalized = normalizeForComparison(row);
    joined += normalized === "" ? "" : `${normalized} `;
  }
  const positions: number[] = [];
  let from = joined.indexOf(target);
  while (from >= 0) {
    positions.push(from);
    from = joined.indexOf(target, from + target.length);
  }
  if (positions.length === 0) {
    return undefined;
  }
  const position = positions[Math.min(Math.max(0, occurrence), positions.length - 1)] as number;
  let low = 0;
  let high = rowStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((rowStarts[middle] as number) <= position) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds).unref?.();
  });
}

/**
 * Scrolls the transcript so the target message is near the top. Waits a few
 * frames for pi to re-render after a session or branch switch. Never throws.
 */
export async function revealInTranscript(tui: TUI | undefined, target: RevealTarget, afterSwitch: boolean): Promise<RevealOutcome> {
  if (tui === undefined) {
    return "unsupported";
  }
  try {
    if (afterSwitch) {
      // Let pi lay out the new transcript before reading rows.
      tui.requestRender();
      await delay(ATTEMPT_DELAY_MS * 2);
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const transcript = readTranscript(tui);
      if (transcript === undefined) {
        return "unsupported";
      }
      for (const needle of target.needles) {
        const row = locateRow(transcript.rows, needle, target.occurrence);
        if (row !== undefined) {
          transcript.scrollView.scrollTo(Math.max(0, row - ROWS_ABOVE), { disableFollow: true });
          tui.requestRender();
          return "revealed";
        }
      }
      tui.requestRender();
      await delay(ATTEMPT_DELAY_MS);
    }
    return "not-found";
  } catch {
    return "unsupported";
  }
}
