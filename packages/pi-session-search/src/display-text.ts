/**
 * Text helpers for the picker: labels, ages, one-line snippets, and the
 * wrapped, highlighted preview. Styling comes in as functions so tests can
 * check the output without a theme.
 */

import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import type { SearchHit } from "./hits.ts";
import { findTermRanges, firstMatchIndex, type TextRange } from "./query.ts";

/** Short label for the kind of a hit, such as "user" or "call bash". */
export function kindLabel(hit: Pick<SearchHit, "kind" | "toolName">): string {
  switch (hit.kind) {
    case "user":
      return "user";
    case "assistant":
      return "assistant";
    case "shell":
      return "shell";
    case "toolCall":
      return hit.toolName === undefined ? "call" : `call ${shortToolName(hit.toolName)}`;
    case "toolResult":
      return hit.toolName === undefined ? "result" : `result ${shortToolName(hit.toolName)}`;
    default:
      return hit.kind satisfies never;
  }
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Splits text into user-perceived characters, so emoji sequences stay whole. */
function graphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), (each) => each.segment);
}

/** Drops namespaces such as "mcp__server__" so labels stay short. */
function shortToolName(name: string): string {
  const separator = name.lastIndexOf("__");
  return separator >= 0 ? name.slice(separator + 2) : name;
}

/** Compact age such as "now", "5m", "3h", "2d", "7mo", or "1y". */
export function relativeAge(timestamp: number, now: number): string {
  if (timestamp <= 0) {
    return "";
  }
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) {
    return "now";
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Math.floor(days / 30)}mo`;
  }
  return `${Math.floor(days / 365)}y`;
}

/** Session name, or its working directory with the home folder shortened to "~". */
export function sessionLabel(
  hit: Pick<SearchHit, "sessionName" | "cwd">,
  homeDirectory: string,
): string {
  if (hit.sessionName !== undefined && hit.sessionName.trim() !== "") {
    return hit.sessionName.trim();
  }
  if (
    homeDirectory !== "" &&
    (hit.cwd === homeDirectory || hit.cwd.startsWith(`${homeDirectory}/`))
  ) {
    return `~${hit.cwd.slice(homeDirectory.length)}`;
  }
  return hit.cwd;
}

/** Truncates from the left, keeping the end of a path visible. */
export function truncateStart(text: string, width: number): string {
  if (width <= 0) {
    return "";
  }
  if (visibleWidth(text) <= width) {
    return text;
  }
  let kept = "";
  const characters = graphemes(text);
  for (let index = characters.length - 1; index >= 0; index -= 1) {
    const next = `${characters[index]}${kept}`;
    if (visibleWidth(next) > width - 1) {
      break;
    }
    kept = next;
  }
  return `…${kept}`;
}

/**
 * Removes terminal escapes and control characters that would break the
 * picker's layout. Tabs become spaces. Newlines stay.
 */
export function cleanForDisplay(text: string): string {
  return (
    stripTerminalSequences(text)
      .replace(/\r\n?/gu, "\n")
      .replace(/\t/gu, "    ")
      // oxlint-disable-next-line no-control-regex -- removing control characters is the point.
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/gu, "")
  );
}

/** Wraps each range with `style`. Ranges must be sorted and must not overlap. */
export function applyRanges(
  text: string,
  ranges: readonly TextRange[],
  style: (part: string) => string,
): string {
  if (ranges.length === 0) {
    return text;
  }
  let output = "";
  let cursor = 0;
  for (const range of ranges) {
    const start = Math.max(range.start, cursor);
    const end = Math.min(range.end, text.length);
    if (end <= start) {
      continue;
    }
    output += text.slice(cursor, start) + style(text.slice(start, end));
    cursor = end;
  }
  return output + text.slice(cursor);
}

/** Most columns of context shown before the first match in a one-line snippet. */
const SNIPPET_LEAD_COLUMNS = 24;

/** Collapses runs of whitespace, including newlines, to single spaces. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ");
}

/**
 * Columns of context to keep before the match: at most a third of the width,
 * and never so many that the match and the closing "…" stop fitting.
 */
export function snippetLeadColumns(width: number, matchColumns = 0): number {
  const roomBesideMatch = width - matchColumns - 1;
  return Math.max(0, Math.min(SNIPPET_LEAD_COLUMNS, Math.floor(width / 3), roomBesideMatch));
}

/**
 * One line of text around the first match, whitespace collapsed, highlighted,
 * and cut to `width` columns. The context before the match is budgeted in
 * display columns, "…" included, so the match stays visible at any width.
 */
export function snippetLine(
  text: string,
  patterns: RegExp[],
  width: number,
  highlight: (part: string) => string,
): string {
  if (width <= 0) {
    return "";
  }
  const cleaned = cleanForDisplay(text);
  const matchAt = firstMatchIndex(cleaned, patterns);
  // Collapse each side on its own so the match position stays known.
  const before = collapseWhitespace(cleaned.slice(0, matchAt)).trimStart();
  const after = collapseWhitespace(cleaned.slice(matchAt, matchAt + width * 4 + 64));

  const firstRange = findTermRanges(after, patterns, 64)[0];
  const matchColumns =
    firstRange !== undefined && firstRange.start === 0
      ? visibleWidth(after.slice(0, firstRange.end))
      : 0;
  // When the text after the match is short, spend the spare width on the lead,
  // so a line that fits is shown whole.
  const budget = Math.max(
    snippetLeadColumns(width, matchColumns),
    width - visibleWidth(after.trimEnd()),
  );
  const beforeCharacters = graphemes(before);
  let start = beforeCharacters.length;
  let used = 0;
  while (start > 0) {
    const next = visibleWidth(beforeCharacters[start - 1] as string);
    // When text is cut off in front, "…" takes one column of the budget.
    const ellipsis = start - 1 > 0 ? 1 : 0;
    if (used + next + ellipsis > budget) {
      break;
    }
    used += next;
    start -= 1;
  }
  let lead = beforeCharacters.slice(start).join("");
  if (start > 0) {
    // Begin at a word boundary so the snippet does not open mid-word.
    const space = lead.indexOf(" ");
    if (space >= 0) {
      lead = lead.slice(space + 1);
    }
    lead = `…${lead}`;
  }
  const flattened = lead === "" ? after.trimStart() : `${lead}${after}`;
  const ranges = findTermRanges(flattened, patterns, 64);
  return truncateToWidth(applyRanges(flattened, ranges, highlight), width, "…");
}

export interface PreviewLines {
  lines: string[];
  /** Index in `lines` of the first row that shows a match. */
  firstMatchRow: number;
}

/** Most wrapped rows a preview builds; enough for any terminal height. */
const MAX_PREVIEW_ROWS = 2000;

/** Stand-ins for a matched character while finding its wrapped row; they never break or join words. */
const NARROW_MARKER = "\u{F0000}";
const WIDE_MARKER = "\u3007";

/**
 * The wrapped row, counted from 0, on which the character at `index` of
 * `line` lands, when `line` is styled with `ranges` and wrapped to `width`.
 * Wraps a copy where that character is swapped for a marker of the same
 * width, so the breaks are unchanged, then finds the marker.
 */
function wrappedRowOf(
  line: string,
  index: number,
  ranges: readonly TextRange[],
  width: number,
  highlight: (part: string) => string,
): number {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let character = "";
  let at = index;
  for (const { segment, index: segmentIndex } of segmenter.segment(line.slice(index))) {
    if (!/\s/u.test(segment)) {
      character = segment;
      at = index + segmentIndex;
      break;
    }
  }
  if (character === "") {
    return 0;
  }
  const marker = visibleWidth(character) >= 2 ? WIDE_MARKER : NARROW_MARKER;
  const markersBefore = line.slice(0, at).split(marker).length - 1;
  const marked = `${line.slice(0, at)}${marker}${line.slice(at + character.length)}`;
  // The swap changes lengths only when the grapheme and marker differ in UTF-16 length; shift later ranges to match.
  const shift = marker.length - character.length;
  const shifted = ranges.map((range) => ({
    start: range.start > at ? range.start + shift : range.start,
    end: range.end > at ? range.end + shift : range.end,
  }));
  const wrapped = wrapTextWithAnsi(applyRanges(marked, shifted, highlight), Math.max(1, width));
  let seen = 0;
  for (let row = 0; row < wrapped.length; row += 1) {
    const count = (wrapped[row] as string).split(marker).length - 1;
    if (seen + count > markersBefore) {
      return row;
    }
    seen += count;
  }
  return 0;
}

/**
 * Wraps the hit text to `width` with matches highlighted, and reports where the
 * first match landed so the preview can open there.
 */
export function previewLines(
  hit: Pick<SearchHit, "text" | "clippedStart" | "clippedEnd">,
  patterns: RegExp[],
  width: number,
  highlight: (part: string) => string,
): PreviewLines {
  const cleaned = cleanForDisplay(hit.text);
  const ranges = findTermRanges(cleaned, patterns);
  const lines: string[] = [];
  if (hit.clippedStart) {
    lines.push("…");
  }
  let firstMatchRow = -1;
  let lineStart = 0;
  let rangeIndex = 0;

  for (const logicalLine of cleaned.split("\n")) {
    const lineEnd = lineStart + logicalLine.length;
    const lineRanges: TextRange[] = [];
    while (rangeIndex < ranges.length && (ranges[rangeIndex] as TextRange).end <= lineStart) {
      rangeIndex += 1;
    }
    for (let index = rangeIndex; index < ranges.length; index += 1) {
      const range = ranges[index] as TextRange;
      if (range.start >= lineEnd) {
        break;
      }
      lineRanges.push({
        start: Math.max(0, range.start - lineStart),
        end: Math.min(logicalLine.length, range.end - lineStart),
      });
    }
    const styled = applyRanges(logicalLine, lineRanges, highlight);
    const wrapped = styled === "" ? [""] : wrapTextWithAnsi(styled, Math.max(1, width));
    const firstRange = lineRanges[0];
    if (firstRange !== undefined && firstMatchRow < 0) {
      firstMatchRow =
        lines.length + wrappedRowOf(logicalLine, firstRange.start, lineRanges, width, highlight);
    }
    lines.push(...wrapped);
    if (lines.length >= MAX_PREVIEW_ROWS) {
      lines.length = MAX_PREVIEW_ROWS;
      lines.push("…");
      break;
    }
    lineStart = lineEnd + 1;
  }
  if (hit.clippedEnd && lines[lines.length - 1] !== "…") {
    lines.push("…");
  }
  return { lines, firstMatchRow: Math.max(0, Math.min(firstMatchRow, lines.length - 1)) };
}

/** What a session header in the /find-all list shows. */
export interface SessionGroupHeader {
  /** Session name, or working directory; see sessionLabel(). */
  label: string;
  /** Hits listed in the group. */
  hitCount: number;
  /** True when the session had more matches than the per-session cap. */
  capped: boolean;
  /** Timestamp of the group's newest hit, 0 when unknown. */
  newestTimestamp: number;
  /** True for the session open in pi. */
  isCurrentSession: boolean;
}

/** Hit count of a session header: "1 match", "7 matches", or "20+ matches" when capped. */
export function groupCountText(hitCount: number, capped: boolean): string {
  if (capped) {
    return `${hitCount}+ matches`;
  }
  return `${hitCount} ${hitCount === 1 ? "match" : "matches"}`;
}

/**
 * One header row for a session group, at most `width` columns, such as
 * "~/work/app · this session · 20+ matches · 3h". The label is cut from the
 * left so the end of a path stays visible; the details are kept whole when
 * they fit.
 */
export function sessionGroupHeaderText(
  header: SessionGroupHeader,
  width: number,
  now: number,
): string {
  if (width <= 0) {
    return "";
  }
  const details: string[] = [];
  if (header.isCurrentSession) {
    details.push("this session");
  }
  details.push(groupCountText(header.hitCount, header.capped));
  const age = relativeAge(header.newestTimestamp, now);
  if (age !== "") {
    details.push(age);
  }
  const separator = " · ";
  const suffix = `${separator}${details.join(separator)}`;
  const label = cleanForDisplay(header.label).replace(/\s+/gu, " ");
  const labelWidth = Math.max(8, width - visibleWidth(suffix));
  return truncateToWidth(`${truncateStart(label, labelWidth)}${suffix}`, width, "…");
}
