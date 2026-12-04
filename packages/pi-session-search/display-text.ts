/**
 * Text helpers for the picker: labels, ages, one-line snippets, and the
 * wrapped, highlighted preview. Styling comes in as functions so tests can
 * check the output without a theme.
 */

import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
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
  }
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
export function sessionLabel(hit: Pick<SearchHit, "sessionName" | "cwd">, homeDirectory: string): string {
  if (hit.sessionName !== undefined && hit.sessionName.trim() !== "") {
    return hit.sessionName.trim();
  }
  if (homeDirectory !== "" && (hit.cwd === homeDirectory || hit.cwd.startsWith(`${homeDirectory}/`))) {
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
  const characters = [...text];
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
  return stripTerminalSequences(text)
    .replace(/\r\n?/gu, "\n")
    .replace(/\t/gu, "    ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/gu, "");
}

/** Wraps each range with `style`. Ranges must be sorted and must not overlap. */
export function applyRanges(text: string, ranges: readonly TextRange[], style: (part: string) => string): string {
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

/** Characters of context shown before the first match in a one-line snippet. */
const SNIPPET_LEAD = 24;

/**
 * One line of text around the first match, whitespace collapsed, highlighted,
 * and cut to `width` columns.
 */
export function snippetLine(text: string, patterns: RegExp[], width: number, highlight: (part: string) => string): string {
  if (width <= 0) {
    return "";
  }
  const cleaned = cleanForDisplay(text);
  const matchAt = firstMatchIndex(cleaned, patterns);
  let start = Math.max(0, matchAt - SNIPPET_LEAD);
  // Begin at a word boundary so the snippet does not open mid-word.
  if (start > 0) {
    const space = cleaned.lastIndexOf(" ", matchAt);
    if (space >= start && space < matchAt) {
      start = space + 1;
    }
  }
  const slice = cleaned.slice(start, start + width * 4 + 64).replace(/\s+/gu, " ");
  const prefix = start > 0 ? "…" : "";
  const flattened = `${prefix}${slice.trimStart()}`;
  const ranges = findTermRanges(flattened, patterns, 64);
  return truncateToWidth(applyRanges(flattened, ranges, highlight), width);
}

export interface PreviewLines {
  lines: string[];
  /** Index in `lines` of the first row that shows a match. */
  firstMatchRow: number;
}

/** Most wrapped rows a preview builds; enough for any terminal height. */
const MAX_PREVIEW_ROWS = 2000;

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
      lineRanges.push({ start: Math.max(0, range.start - lineStart), end: Math.min(logicalLine.length, range.end - lineStart) });
    }
    if (lineRanges.length > 0 && firstMatchRow < 0) {
      firstMatchRow = lines.length;
    }
    const styled = applyRanges(logicalLine, lineRanges, highlight);
    const wrapped = styled === "" ? [""] : wrapTextWithAnsi(styled, Math.max(1, width));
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
  return { lines, firstMatchRow: Math.max(0, firstMatchRow) };
}
