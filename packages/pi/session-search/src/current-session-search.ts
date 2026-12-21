/**
 * /find: searches the current session in memory, across every branch.
 */

import { fuzzyMatch } from "@earendil-works/pi-tui";

import { type SearchHit, windowAroundMatch } from "./hits.ts";
import {
  cwdMatches,
  inTimeRange,
  kindAllowed,
  matchesItem,
  parseQuery,
  type ParsedQuery,
  resolveTimeRange,
  type RoleFilter,
  sessionNameMatches,
  termPatterns,
  type TimeRange,
  toolNameMatches,
} from "./query.ts";
import { extractSearchableItems, type SearchableItem } from "./searchable-text.ts";

/** What the searcher needs to know about the open session. Plain data, so tests can build it. */
export interface CurrentSessionSnapshot {
  sessionFile: string | undefined;
  sessionId: string;
  sessionName?: string;
  cwd: string;
  /** Every entry of the session file, in file order. */
  entries: readonly unknown[];
  /** Entry ids on the branch that is open now. */
  activeEntryIds: ReadonlySet<string>;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** Number of matches, which can exceed hits.length. */
  total: number;
  /** True when no literal match existed and the hits come from the fuzzy fallback. */
  fuzzy: boolean;
}

/** Current-session matches for merging into the all-sessions results. */
export interface AllSessionsOutcome {
  /** Newest first, at most the per-session limit. */
  hits: SearchHit[];
  /** True when more matches existed than the per-session limit allowed. */
  hasMore: boolean;
}

/** How much of each message the fuzzy fallback looks at. */
const FUZZY_PREFIX_CHARS = 160;

export class CurrentSessionSearcher {
  private readonly snapshot: CurrentSessionSnapshot;
  /** Newest first, which is the result order. */
  private readonly items: SearchableItem[];

  constructor(snapshot: CurrentSessionSnapshot) {
    this.snapshot = snapshot;
    const items: SearchableItem[] = [];
    for (const entry of snapshot.entries) {
      items.push(...extractSearchableItems(entry));
    }
    items.reverse();
    // Entries are in append order; a stable sort keeps that order for equal timestamps.
    items.sort((left, right) => right.timestamp - left.timestamp);
    this.items = items;
  }

  /** The open session's file. Undefined for a session that has not been saved. */
  get sessionFile(): string | undefined {
    return this.snapshot.sessionFile;
  }

  /**
   * Key of this session in grouped results, the same as the picker's group
   * key: the session file, or the session id when there is no file.
   */
  get sessionKey(): string {
    return this.snapshot.sessionFile ?? this.snapshot.sessionId;
  }

  /**
   * True when `hit` belongs to this session: the same session file, or the
   * same session id when this session has no file.
   */
  isSameSession(hit: Pick<SearchHit, "sessionFile" | "sessionId">): boolean {
    const file = this.snapshot.sessionFile;
    return file === undefined
      ? hit.sessionId === this.snapshot.sessionId
      : hit.sessionFile === file;
  }

  /** True when `hit` belongs to this session, so fullText() can answer for it. */
  owns(hit: Pick<SearchHit, "sessionFile" | "sessionId">): boolean {
    return this.snapshot.sessionFile === undefined
      ? hit.sessionFile === undefined && hit.sessionId === this.snapshot.sessionId
      : hit.sessionFile === this.snapshot.sessionFile;
  }

  /** The whole text of an item, which a hit may only show part of. Undefined if unknown. */
  fullText(entryId: string, part: number): string | undefined {
    return this.items.find((item) => item.entryId === entryId && item.part === part)?.text;
  }

  /** Number of searchable items, for the picker's status line. */
  get size(): number {
    return this.items.length;
  }

  /**
   * Finds matches newest first. `now` is the time relative since: and until:
   * values count back from; the picker passes the time of the keystroke.
   */
  search(
    queryText: string,
    roleFilter: RoleFilter,
    limit = 500,
    now: number = Date.now(),
    pinnedIds?: ReadonlySet<string>,
  ): SearchOutcome {
    const query = parseQuery(queryText, pinnedIds !== undefined);
    // name: applies to the whole session, so it keeps every message or none.
    if (query.name !== undefined && !sessionNameMatches(this.snapshot.sessionName, query.name)) {
      return { hits: [], total: 0, fuzzy: false };
    }
    const timeRange = resolveTimeRange(query, now);
    const patterns = termPatterns(query);
    const hits: SearchHit[] = [];
    let total = 0;
    const candidates =
      query.pinnedOnly && pinnedIds !== undefined
        ? this.items.filter((item) => pinnedIds.has(item.entryId))
        : this.items;

    for (const item of candidates) {
      if (
        !inTimeRange(item.timestamp, timeRange) ||
        !matchesItem(item, query, roleFilter, patterns)
      ) {
        continue;
      }
      total += 1;
      if (hits.length < limit) {
        hits.push(this.toHit(item, patterns, false));
      }
    }

    if (total === 0 && query.terms.length > 0) {
      return this.fuzzySearch(candidates, query, timeRange, roleFilter, limit);
    }
    return { hits, total, fuzzy: false };
  }

  /**
   * Matches of this session for /find-all, which uses them instead of the
   * index's possibly outdated copy. Follows the index search: literal matches
   * only, no fuzzy fallback, cwd: and name: checked against this session,
   * since: and until: counted back from `now`, and at most `perSessionLimit` hits.
   */
  searchForAllSessions(
    queryText: string,
    roleFilter: RoleFilter,
    perSessionLimit: number,
    now: number = Date.now(),
  ): AllSessionsOutcome {
    const query = parseQuery(queryText);
    if (query.cwd !== undefined && !cwdMatches(this.snapshot.cwd, query.cwd)) {
      return { hits: [], hasMore: false };
    }
    if (query.name !== undefined && !sessionNameMatches(this.snapshot.sessionName, query.name)) {
      return { hits: [], hasMore: false };
    }
    const timeRange = resolveTimeRange(query, now);
    const patterns = termPatterns(query);
    const hits: SearchHit[] = [];
    for (const item of this.items) {
      if (
        !inTimeRange(item.timestamp, timeRange) ||
        !matchesItem(item, query, roleFilter, patterns)
      ) {
        continue;
      }
      if (hits.length >= perSessionLimit) {
        return { hits, hasMore: true };
      }
      hits.push(this.toHit(item, patterns, false));
    }
    return { hits, hasMore: false };
  }

  /** Fallback when nothing matches literally: fuzzy-match the start of each message. */
  private fuzzySearch(
    candidates: readonly SearchableItem[],
    query: ParsedQuery,
    timeRange: TimeRange,
    roleFilter: RoleFilter,
    limit: number,
  ): SearchOutcome {
    const scored: Array<{ item: SearchableItem; score: number; order: number }> = [];
    candidates.forEach((item, order) => {
      if (!inTimeRange(item.timestamp, timeRange) || !kindAllowed(item.kind, query, roleFilter)) {
        return;
      }
      if (query.toolName !== undefined && !toolNameMatches(item.toolName, query.toolName)) {
        return;
      }
      const result = fuzzyMatch(query.fuzzyText, item.text.slice(0, FUZZY_PREFIX_CHARS));
      if (result.matches) {
        scored.push({ item, score: result.score, order });
      }
    });
    scored.sort((left, right) => left.score - right.score || left.order - right.order);
    const hits = scored.slice(0, limit).map(({ item }) => this.toHit(item, [], true));
    return { hits, total: scored.length, fuzzy: true };
  }

  private toHit(item: SearchableItem, patterns: RegExp[], fuzzy: boolean): SearchHit {
    const window = windowAroundMatch(item.text, patterns);
    const hit: SearchHit = {
      sessionFile: this.snapshot.sessionFile,
      sessionId: this.snapshot.sessionId,
      cwd: this.snapshot.cwd,
      entryId: item.entryId,
      part: item.part,
      kind: item.kind,
      timestamp: item.timestamp,
      onActiveBranch: this.snapshot.activeEntryIds.has(item.entryId),
      text: window.text,
      clippedStart: window.clippedStart,
      clippedEnd: window.clippedEnd,
      fuzzy,
    };
    if (this.snapshot.sessionName !== undefined) {
      hit.sessionName = this.snapshot.sessionName;
    }
    if (item.toolName !== undefined) {
      hit.toolName = item.toolName;
    }
    return hit;
  }
}
