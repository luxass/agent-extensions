/**
 * Query syntax for /find and /find-all, and the exact matching rules.
 *
 * Both scopes verify every hit with matchesItem(), so the index can return
 * loose candidates and results still follow these rules. The index worker
 * loads this module too, so it has type annotations only and no Pi packages.
 */

import type { ItemKind } from "./searchable-text.ts";

/** Role filter cycled with Tab in the picker. */
export type RoleFilter = "all" | "user" | "assistant" | "tools";

export const ROLE_FILTERS: readonly RoleFilter[] = ["all", "user", "assistant", "tools"];

export interface ParsedQuery {
  /** Literal terms. Every one must appear in the item text. */
  terms: string[];
  /** True when a term has an uppercase letter (smart case). */
  caseSensitive: boolean;
  /** Restrict /find to pinned entries when pin support is available. */
  pinnedOnly?: true;
  /** Item kinds allowed by a role prefix. Undefined means any kind. */
  kinds?: ItemKind[];
  /** Tool name from t:NAME, tc:NAME, or tr:NAME. */
  toolName?: string;
  /** Working-directory filter from cwd:TEXT. Only the all-sessions scope uses it. */
  cwd?: string;
  /** Session-name filter from name:TEXT or title:TEXT. Smart case, like terms. */
  name?: string;
  /** Earliest message time from since:VALUE. See resolveTimeRange(). */
  since?: TimeBound;
  /** Message time from until:VALUE; messages must be older. See resolveTimeRange(). */
  until?: TimeBound;
  /**
   * One note per filter whose value could not be read, such as `since:yesterday`.
   * The filter is ignored, and the picker shows the note in its status line.
   */
  invalidFilterNotes?: string[];
  /** The terms joined by spaces, for the fuzzy fallback. */
  fuzzyText: string;
}

/**
 * A point in time written in a query. `ago` counts back from the time of the
 * search, which the caller passes in; `date` is already absolute.
 */
export type TimeBound =
  | { type: "ago"; milliseconds: number }
  | {
      type: "date";
      /** Milliseconds since the epoch. */
      time: number;
    };

/** Absolute bounds of a query's time filters, in milliseconds since the epoch. */
export interface TimeRange {
  /** Messages at or after this time. */
  since?: number;
  /** Messages before this time. */
  until?: number;
}

const HOUR_MS = 60 * 60 * 1000;

const DURATION_UNIT_MS: Record<string, number> = {
  h: HOUR_MS,
  d: 24 * HOUR_MS,
  w: 7 * 24 * HOUR_MS,
};

/**
 * Reads `2d`, `3h`, `1w`, or a date such as `2026-11-01`, which means the
 * start of that day in local time. Undefined when the value is neither.
 */
export function parseTimeBound(value: string): TimeBound | undefined {
  const duration = /^(\d+)([hdw])$/iu.exec(value);
  if (duration !== null) {
    const unit = DURATION_UNIT_MS[(duration[2] as string).toLowerCase()] as number;
    return { type: "ago", milliseconds: Number(duration[1]) * unit };
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (date !== null) {
    const year = Number(date[1]);
    const monthIndex = Number(date[2]) - 1;
    const day = Number(date[3]);
    const start = new Date(year, monthIndex, day);
    // Date rolls over out-of-range parts, so 2026-02-30 would become March 2.
    if (
      start.getFullYear() !== year ||
      start.getMonth() !== monthIndex ||
      start.getDate() !== day
    ) {
      return undefined;
    }
    return { type: "date", time: start.getTime() };
  }
  return undefined;
}

function timeBoundAt(bound: TimeBound, now: number): number {
  return bound.type === "ago" ? now - bound.milliseconds : bound.time;
}

/** Turns the query's since: and until: into absolute times, counting back from `now`. */
export function resolveTimeRange(query: ParsedQuery, now: number): TimeRange {
  const range: TimeRange = {};
  if (query.since !== undefined) {
    range.since = timeBoundAt(query.since, now);
  }
  if (query.until !== undefined) {
    range.until = timeBoundAt(query.until, now);
  }
  return range;
}

/** True when the timestamp is at or after `since` and before `until`. */
export function inTimeRange(timestamp: number, range: TimeRange): boolean {
  if (range.since !== undefined && timestamp < range.since) {
    return false;
  }
  return range.until === undefined || timestamp < range.until;
}

function invalidTimeNote(prefix: string): string {
  return `${prefix}: needs a duration like 2d or a date like 2026-11-01`;
}

const KINDS_BY_ROLE_FILTER: Record<RoleFilter, ItemKind[] | undefined> = {
  all: undefined,
  user: ["user", "shell"],
  assistant: ["assistant"],
  tools: ["toolCall", "toolResult"],
};

interface RolePrefix {
  kinds: ItemKind[];
  /** True when the value after the colon names a tool instead of adding a term. */
  takesToolName: boolean;
}

const ROLE_PREFIXES: Record<string, RolePrefix> = {
  u: { kinds: ["user", "shell"], takesToolName: false },
  user: { kinds: ["user", "shell"], takesToolName: false },
  a: { kinds: ["assistant"], takesToolName: false },
  assistant: { kinds: ["assistant"], takesToolName: false },
  t: { kinds: ["toolCall", "toolResult"], takesToolName: true },
  tool: { kinds: ["toolCall", "toolResult"], takesToolName: true },
  tc: { kinds: ["toolCall"], takesToolName: true },
  call: { kinds: ["toolCall"], takesToolName: true },
  tr: { kinds: ["toolResult"], takesToolName: true },
  result: { kinds: ["toolResult"], takesToolName: true },
};

interface RawToken {
  text: string;
  /** True when the token began with a quote, which makes it a literal term. */
  literal: boolean;
  hasQuotes: boolean;
}

/** Splits on whitespace. Double quotes group words; `u:"two words"` stays one token. */
function tokenize(input: string): RawToken[] {
  const tokens: RawToken[] = [];
  let current = "";
  let literal = false;
  let hasQuotes = false;
  let inQuotes = false;
  let started = false;

  const finish = (): void => {
    if (started) {
      tokens.push({ text: current, literal, hasQuotes });
    }
    current = "";
    literal = false;
    hasQuotes = false;
    started = false;
  };

  for (const char of input) {
    if (char === '"') {
      if (!started) {
        literal = true;
      }
      hasQuotes = true;
      inQuotes = !inQuotes;
      started = true;
      continue;
    }
    if (!inQuotes && /\s/u.test(char)) {
      finish();
      continue;
    }
    current += char;
    started = true;
  }
  finish();
  return tokens;
}

function hasUppercase(text: string): boolean {
  return text !== text.toLowerCase();
}

/** Parses the query text typed in the picker or passed to the command. */
export function parseQuery(input: string, enablePins = false): ParsedQuery {
  const terms: string[] = [];
  let pinnedOnly = false;
  let kinds: ItemKind[] | undefined;
  let toolName: string | undefined;
  let cwd: string | undefined;
  let name: string | undefined;
  let since: TimeBound | undefined;
  let until: TimeBound | undefined;
  const invalidFilterNotes: string[] = [];

  for (const token of tokenize(input)) {
    if (enablePins && !token.hasQuotes && token.text === "is:pinned") {
      pinnedOnly = true;
      continue;
    }
    const colon = token.text.indexOf(":");
    if (colon > 0 && !token.literal) {
      const prefix = token.text.slice(0, colon).toLowerCase();
      const value = token.text.slice(colon + 1);
      const role = ROLE_PREFIXES[prefix];
      if (role !== undefined) {
        kinds = role.kinds;
        if (value !== "") {
          if (role.takesToolName) {
            toolName = value;
          } else {
            terms.push(value);
          }
        }
        continue;
      }
      if (prefix === "cwd") {
        if (value !== "") {
          cwd = value;
        }
        continue;
      }
      if (prefix === "name" || prefix === "title") {
        if (value !== "") {
          name = value;
        }
        continue;
      }
      if (prefix === "since" || prefix === "until") {
        const bound = parseTimeBound(value);
        if (bound === undefined) {
          invalidFilterNotes.push(invalidTimeNote(prefix));
        } else if (prefix === "since") {
          since = bound;
        } else {
          until = bound;
        }
        continue;
      }
    }
    if (token.text !== "") {
      terms.push(token.text);
    }
  }

  const parsed: ParsedQuery = {
    terms,
    caseSensitive: terms.some(hasUppercase),
    fuzzyText: terms.join(" "),
  };
  if (pinnedOnly) {
    parsed.pinnedOnly = true;
  }
  if (kinds !== undefined) {
    parsed.kinds = kinds;
  }
  if (toolName !== undefined) {
    parsed.toolName = toolName;
  }
  if (cwd !== undefined) {
    parsed.cwd = cwd;
  }
  if (name !== undefined) {
    parsed.name = name;
  }
  if (since !== undefined) {
    parsed.since = since;
  }
  if (until !== undefined) {
    parsed.until = until;
  }
  if (invalidFilterNotes.length > 0) {
    parsed.invalidFilterNotes = invalidFilterNotes;
  }
  return parsed;
}

/** True when the query has no terms and no filters, so it matches everything. */
export function isEmptyQuery(query: ParsedQuery): boolean {
  return (
    query.terms.length === 0 &&
    query.pinnedOnly === undefined &&
    query.kinds === undefined &&
    query.toolName === undefined &&
    query.cwd === undefined &&
    query.name === undefined &&
    query.since === undefined &&
    query.until === undefined
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Folds text for the /find-all substring index, so the index can find
 * candidates for the case-insensitive matching done by termPatterns().
 *
 * termPatterns() uses the `iu` flags, which compare characters by Unicode
 * simple case folding. Lowercasing and then uppercasing maps every character
 * of one such folding class to the same text: `k`, `K`, and the Kelvin sign
 * all become `K`, and `s`, `S`, and the long s all become `S`. Whenever a term
 * matches a text under `iu`, the folded term is therefore a substring of the
 * folded text. The reverse need not hold, because the folding can be looser
 * (`ß` becomes `SS`), so the index only finds candidates and matchesItem()
 * decides. The fold is used only for index lookups, never for display.
 */
export function foldForIndex(text: string): string {
  return text.toLowerCase().toUpperCase();
}

/** Builds one global regular expression per term, honoring smart case. */
export function termPatterns(query: ParsedQuery): RegExp[] {
  const flags = query.caseSensitive ? "gu" : "giu";
  return query.terms.map((term) => new RegExp(escapeRegExp(term), flags));
}

/** True when the kind passes both the query's role prefix and the picker's role filter. */
export function kindAllowed(kind: ItemKind, query: ParsedQuery, roleFilter: RoleFilter): boolean {
  const filterKinds = KINDS_BY_ROLE_FILTER[roleFilter];
  if (filterKinds !== undefined && !filterKinds.includes(kind)) {
    return false;
  }
  return query.kinds === undefined || query.kinds.includes(kind);
}

/** Matches a tool name exactly, ignoring case, or the last `__`-separated part of it. */
export function toolNameMatches(actual: string | undefined, wanted: string): boolean {
  if (actual === undefined) {
    return false;
  }
  const actualLower = actual.toLowerCase();
  const wantedLower = wanted.toLowerCase();
  if (actualLower === wantedLower) {
    return true;
  }
  const separator = actualLower.lastIndexOf("__");
  return separator >= 0 && actualLower.slice(separator + 2) === wantedLower;
}

/** Smart-case substring test for the cwd: filter. */
export function cwdMatches(cwd: string, wanted: string): boolean {
  if (hasUppercase(wanted)) {
    return cwd.includes(wanted);
  }
  return cwd.toLowerCase().includes(wanted.toLowerCase());
}

/**
 * Smart-case substring test for the name: filter, with the same case rules as
 * terms. A session without a name never matches.
 */
export function sessionNameMatches(sessionName: string | undefined, wanted: string): boolean {
  if (sessionName === undefined) {
    return false;
  }
  const flags = hasUppercase(wanted) ? "u" : "iu";
  return new RegExp(escapeRegExp(wanted), flags).test(sessionName);
}

/** The fields of an item that the matching rules look at. */
export interface MatchableItem {
  kind: ItemKind;
  toolName?: string;
  text: string;
}

/**
 * Checks role, tool name, and terms. The caller handles session, time, and pin filters.
 */
export function matchesItem(
  item: MatchableItem,
  query: ParsedQuery,
  roleFilter: RoleFilter,
  patterns: RegExp[] = termPatterns(query),
): boolean {
  if (!kindAllowed(item.kind, query, roleFilter)) {
    return false;
  }
  if (query.toolName !== undefined && !toolNameMatches(item.toolName, query.toolName)) {
    return false;
  }
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    if (!pattern.test(item.text)) {
      return false;
    }
  }
  return true;
}

/** A half-open character range [start, end) in a text. */
export interface TextRange {
  start: number;
  end: number;
}

/**
 * Finds every occurrence of every term, sorted and merged, for highlighting.
 * Stops after `limit` ranges so huge texts stay cheap.
 */
export function findTermRanges(text: string, patterns: RegExp[], limit = 2000): TextRange[] {
  const ranges: TextRange[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match = pattern.exec(text);
    while (match !== null && ranges.length < limit) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
      } else {
        ranges.push({ start: match.index, end: match.index + match[0].length });
      }
      match = pattern.exec(text);
    }
  }
  ranges.sort((left, right) => left.start - right.start || left.end - right.end);

  const merged: TextRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/** Index of the first term occurrence, or 0 when there are no terms. */
export function firstMatchIndex(text: string, patterns: RegExp[]): number {
  let first = -1;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (match !== null && (first < 0 || match.index < first)) {
      first = match.index;
    }
  }
  return first < 0 ? 0 : first;
}

/**
 * Where the match is in a multi-term query's text: the line where the terms
 * match best, scored by the total length of the distinct terms found on it,
 * so a short term such as "a", which matches almost anywhere, does not pull
 * the needle to the top. Ties go to the earlier line. Within the line, the
 * earliest match. Falls back to the first match of any term when no line has
 * one, which happens only when the patterns do not match the text.
 */
export function bestMatchIndex(text: string, patterns: RegExp[]): number {
  let bestIndex = -1;
  let bestScore = 0;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    let score = 0;
    let firstInLine = -1;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      const match = pattern.exec(line);
      if (match !== null) {
        score += Math.max(1, match[0].length);
        if (firstInLine < 0 || match.index < firstInLine) {
          firstInLine = match.index;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIndex = lineStart + firstInLine;
    }
    if (newline < 0) {
      break;
    }
    lineStart = newline + 1;
  }
  return bestIndex < 0 ? firstMatchIndex(text, patterns) : bestIndex;
}
