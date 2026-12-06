/**
 * Scrolls pi's fullscreen transcript to a message.
 *
 * pi has no public API for this, so this module reads pi-tui and pi internals:
 * the fullscreen renderer's last layout (`currentLayout`), its primary scroll
 * view, the rendered transcript rows, and the per-child row cache that pi-tui
 * containers keep (`childLines`). pi's message components store the session
 * entry id (`messageId`) and tool components store the tool call id
 * (`toolCallId`), so a message can be found by identity before falling back
 * to text search. Tool components also have `setExpanded`, which is used to
 * expand one tool's collapsed output when the match is inside it.
 *
 * Every step is feature-detected and nothing here throws. When anything is
 * missing, callers get "unsupported" and fall back to closing the picker with
 * a notice. Keep all internal access here.
 */

import { stripTerminalSequences, type TUI } from "@earendil-works/pi-tui";

/**
 * What a reveal did. "collapsed" means the tool component was found but the
 * matched text is not rendered in it, as when its output is collapsed; the
 * transcript then shows the top of that tool call.
 */
export type RevealOutcome = "revealed" | "collapsed" | "not-found" | "unsupported";

/** Identity of the transcript component that renders a message. */
export interface TranscriptIdentity {
  /** Session entry id, which pi stores as `messageId` on user and assistant message components. */
  messageId?: string;
  /** Tool call id, which pi stores as `toolCallId` on tool execution components. */
  toolCallId?: string;
}

/** A text to look for, and which of its occurrences belongs to the message. */
export interface TranscriptNeedle {
  text: string;
  /**
   * Occurrences of `text` rendered before the message's own one, counted over
   * the whole transcript (0-based). May be counted when first read.
   */
  occurrence: number;
  /** Occurrences of `text` inside the message before the matched one (0-based). Used within an identified component. */
  occurrenceInMessage: number;
  /**
   * True when finding this needle shows the match itself: the words at the
   * match, or a tool call's argument, which renders in the call's header.
   * Not set for the start of the message, which only shows where it begins.
   */
  pinpoints?: boolean;
}

export interface RevealTarget {
  /** Tried first. Undefined when the message kind has no identity in the transcript. */
  identity?: TranscriptIdentity;
  /** Texts to look for, best first. Each is tried until one is found. */
  needles: TranscriptNeedle[];
}

/** Rows kept above the message after scrolling, so its start is easy to see. */
const ROWS_ABOVE = 2;
/** Attempts to find the message while pi re-renders after a switch. */
const ATTEMPTS = 12;
const ATTEMPT_DELAY_MS = 50;
/** Deepest component nesting walked when looking for an identity. */
const MAX_COMPONENT_DEPTH = 32;

interface ScrollViewLike {
  scrollTo(row: number, options?: { disableFollow?: boolean }): void;
}

interface TranscriptView {
  scrollView: ScrollViewLike;
  rows: readonly string[];
  /** The component rendered inside the scroll view, when the layout exposes it. */
  content: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Finds the layout box that renders `scrollView`. */
function findScrollBox(
  box: unknown,
  scrollView: unknown,
  depth = 0,
): Record<string, unknown> | undefined {
  if (!isRecord(box) || depth > 64) {
    return undefined;
  }
  if (box.scrollView === scrollView && Array.isArray(box.scrollContentLines)) {
    return box;
  }
  if (!Array.isArray(box.children)) {
    return undefined;
  }
  for (const child of box.children) {
    const found = findScrollBox(child, scrollView, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** Reads the transcript of the fullscreen renderer, or undefined when not available. */
function readTranscript(tui: TUI): TranscriptView | undefined {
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
    const box = findScrollBox(layout.root, scrollView);
    if (box === undefined) {
      return undefined;
    }
    const rows = box.scrollContentLines as unknown[];
    if (!rows.every((row) => typeof row === "string")) {
      return undefined;
    }
    const children: unknown = box.children;
    const contentBox: unknown = Array.isArray(children) ? (children as unknown[])[0] : undefined;
    const content = isRecord(contentBox) ? contentBox.component : undefined;
    return { scrollView: scrollView as unknown as ScrollViewLike, rows, content };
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

/** Transcript rows normalized and joined once, so several needles can be searched in them. */
export interface NormalizedRows {
  /** Every non-empty normalized row followed by a space. */
  joined: string;
  /** Where each row starts in `joined`. */
  rowStarts: number[];
}

/** Normalizes `rows` with normalizeForComparison() and joins them for locateRowIn(). */
export function normalizeRows(rows: readonly string[]): NormalizedRows {
  const rowStarts: number[] = [];
  let joined = "";
  for (const row of rows) {
    rowStarts.push(joined.length);
    const normalized = normalizeForComparison(row);
    joined += normalized === "" ? "" : `${normalized} `;
  }
  return { joined, rowStarts };
}

/**
 * Returns the transcript row where the chosen occurrence of a needle starts,
 * or undefined when the needle occurs fewer than `occurrence + 1` times. A
 * missing occurrence is a miss, never a guess at another occurrence.
 */
export function locateRow(
  rows: readonly string[],
  needle: string,
  occurrence: number,
): number | undefined {
  if (normalizeForComparison(needle) === "" || occurrence < 0) {
    return undefined;
  }
  return locateRowIn(normalizeRows(rows), needle, occurrence);
}

/** locateRow() on rows normalized once with normalizeRows(). */
export function locateRowIn(
  rows: NormalizedRows,
  needle: string,
  occurrence: number,
): number | undefined {
  const target = normalizeForComparison(needle);
  if (target === "" || occurrence < 0) {
    return undefined;
  }
  const { joined, rowStarts } = rows;
  let position = joined.indexOf(target);
  for (let skipped = 0; skipped < occurrence && position >= 0; skipped += 1) {
    position = joined.indexOf(target, position + target.length);
  }
  if (position < 0) {
    return undefined;
  }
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

/** Rows a component rendered, and where they start in the transcript. */
export interface ComponentRows {
  start: number;
  count: number;
  /** The component itself, for feature-detected actions such as expanding it. */
  component: Record<string, unknown>;
}

function componentHasIdentity(
  component: Record<string, unknown>,
  identity: TranscriptIdentity,
): boolean {
  if (identity.messageId !== undefined && component.messageId === identity.messageId) {
    return true;
  }
  return identity.toolCallId !== undefined && component.toolCallId === identity.toolCallId;
}

/** The per-child row cache of a pi-tui Container, when it has one that matches its row count. */
function cachedChildRows(
  component: Record<string, unknown>,
  expectedRows: number,
): Array<{ child: unknown; rows: number }> | undefined {
  const cache = component.childLines;
  if (
    !isRecord(cache) ||
    !Array.isArray(cache.children) ||
    !Array.isArray(cache.parts) ||
    !Array.isArray(cache.lines)
  ) {
    return undefined;
  }
  if (cache.children.length !== cache.parts.length || cache.lines.length !== expectedRows) {
    return undefined;
  }
  const children: Array<{ child: unknown; rows: number }> = [];
  for (let index = 0; index < cache.children.length; index += 1) {
    const part: unknown = cache.parts[index];
    if (!Array.isArray(part)) {
      return undefined;
    }
    children.push({ child: cache.children[index], rows: part.length });
  }
  return children;
}

/**
 * Finds the rows of the first component with the given identity, walking the
 * row caches pi-tui containers keep from their last render. Walks only caches
 * whose row counts add up, so a stale cache never yields a wrong row.
 */
export function findComponentRows(
  content: unknown,
  totalRows: number,
  identity: TranscriptIdentity,
): ComponentRows | undefined {
  if (identity.messageId === undefined && identity.toolCallId === undefined) {
    return undefined;
  }
  const visit = (
    component: unknown,
    start: number,
    count: number,
    depth: number,
  ): ComponentRows | undefined => {
    if (!isRecord(component) || depth > MAX_COMPONENT_DEPTH) {
      return undefined;
    }
    if (componentHasIdentity(component, identity)) {
      return count > 0 ? { start, count, component } : undefined;
    }
    const children = cachedChildRows(component, count);
    if (children === undefined) {
      return undefined;
    }
    let offset = start;
    for (const { child, rows } of children) {
      const found = visit(child, offset, rows, depth + 1);
      if (found !== undefined) {
        return found;
      }
      offset += rows;
    }
    return undefined;
  };
  try {
    return visit(content, 0, totalRows, 0);
  } catch {
    return undefined;
  }
}

/** Where a target is in the transcript. */
export interface TargetLocation {
  row: number;
  /**
   * Set when the target's tool component is rendered but the match is not
   * found inside it, usually because its output is collapsed. `row` is then
   * the start of the message when that is found, else the top of the component.
   */
  hiddenInTool?: Record<string, unknown>;
}

/**
 * The transcript row to show for a target: the identified component first,
 * refined to the matched text inside it when that text is found there; then
 * the needles, each with its own occurrence count.
 */
export function locateTarget(
  rows: readonly string[],
  content: unknown,
  target: RevealTarget,
): TargetLocation | undefined {
  if (target.identity !== undefined) {
    const found = findComponentRows(content, rows.length, target.identity);
    if (found !== undefined) {
      // Message text can render differently from its source, so only a tool
      // component, whose output pi collapses, counts as hiding the match.
      const isTool =
        target.identity.toolCallId !== undefined &&
        found.component.toolCallId === target.identity.toolCallId;
      // In a tool, finding only the start of the message is not finding the
      // match: collapsed output can show its first lines and hide the rest.
      const needsPinpoint = isTool && target.needles.some((needle) => needle.pinpoints === true);
      // Normalized once for all needles, and only when there is a needle to look for.
      let componentRows: NormalizedRows | undefined;
      let startRow: number | undefined;
      for (const needle of target.needles) {
        componentRows ??= normalizeRows(rows.slice(found.start, found.start + found.count));
        const row = locateRowIn(componentRows, needle.text, needle.occurrenceInMessage);
        if (row === undefined) {
          continue;
        }
        if (!needsPinpoint || needle.pinpoints === true) {
          return { row: found.start + row };
        }
        startRow ??= found.start + row;
      }
      return isTool && target.needles.length > 0
        ? { row: startRow ?? found.start, hiddenInTool: found.component }
        : { row: found.start };
    }
  }
  let allRows: NormalizedRows | undefined;
  for (const needle of target.needles) {
    allRows ??= normalizeRows(rows);
    const row = locateRowIn(allRows, needle.text, needle.occurrence);
    if (row !== undefined) {
      return { row };
    }
  }
  return undefined;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds).unref?.();
  });
}

export interface RevealOptions {
  /**
   * Keep waiting while the match is hidden in its tool component, because
   * tool output was just expanded and pi has not re-rendered yet.
   */
  afterExpand?: boolean;
}

/**
 * Scrolls the transcript so the target message is near the top. Waits a few
 * frames for pi to re-render after a session or branch switch. When the
 * match is hidden in collapsed tool output, scrolls to the top of the tool
 * call and returns "collapsed". Never throws.
 */
export async function revealInTranscript(
  tui: TUI | undefined,
  target: RevealTarget,
  afterSwitch: boolean,
  options: RevealOptions = {},
): Promise<RevealOutcome> {
  if (tui === undefined) {
    return "unsupported";
  }
  try {
    if (afterSwitch || options.afterExpand === true) {
      // Let pi lay out the new transcript before reading rows.
      tui.requestRender();
      await delay(ATTEMPT_DELAY_MS * 2);
    }
    let hiddenRow: number | undefined;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const transcript = readTranscript(tui);
      if (transcript === undefined) {
        return "unsupported";
      }
      const location = locateTarget(transcript.rows, transcript.content, target);
      const hidden = location?.hiddenInTool !== undefined;
      if (location !== undefined && (!hidden || options.afterExpand !== true)) {
        transcript.scrollView.scrollTo(Math.max(0, location.row - ROWS_ABOVE), {
          disableFollow: true,
        });
        tui.requestRender();
        return hidden ? "collapsed" : "revealed";
      }
      if (location !== undefined) {
        hiddenRow = location.row;
      }
      tui.requestRender();
      await delay(ATTEMPT_DELAY_MS);
    }
    if (hiddenRow !== undefined) {
      // Expanding did not bring the match into view; show the tool call at least.
      const transcript = readTranscript(tui);
      transcript?.scrollView.scrollTo(Math.max(0, hiddenRow - ROWS_ABOVE), { disableFollow: true });
      tui.requestRender();
      return "collapsed";
    }
    return "not-found";
  } catch {
    return "unsupported";
  }
}

/**
 * Expands the output of the tool component that hides the target, through
 * the `setExpanded` method pi's tool components have. Returns false when the
 * component is not found, is already expanded, or has no such method. Pi
 * applies this to one component only; its global tool expansion setting
 * stays as it was. Never throws.
 */
export function expandHiddenToolOutput(tui: TUI | undefined, target: RevealTarget): boolean {
  if (tui === undefined) {
    return false;
  }
  try {
    const transcript = readTranscript(tui);
    if (transcript === undefined) {
      return false;
    }
    const component = locateTarget(transcript.rows, transcript.content, target)?.hiddenInTool;
    if (
      component === undefined ||
      component.expanded === true ||
      typeof component.setExpanded !== "function"
    ) {
      return false;
    }
    (component.setExpanded as (expanded: boolean) => void).call(component, true);
    tui.requestRender();
    return true;
  } catch {
    return false;
  }
}
