/**
 * The /find and /find-all picker: a query prompt, a result list, and a
 * preview of the selected match. It searches the current session in memory
 * and all sessions through the index worker, and never blocks on the index.
 * In all sessions, the open session's hits come from memory, not the index.
 */

import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  type Input,
  matchesKey,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  messageBrowserAction,
  messageBrowserInput,
  editMessageQuery,
  messageColumns,
  messagePaneLayout,
} from "@luxass/message-browser";

import type { AllSessionsOutcome, CurrentSessionSearcher } from "./current-session-search.ts";
import {
  kindLabel,
  previewLines,
  relativeAge,
  sessionGroupHeaderText,
  sessionLabel,
  snippetLine,
} from "./display-text.ts";
import { hitKey, type SearchHit } from "./hits.ts";
import type { IndexSearcher, IndexUpdater } from "./index-client.ts";
import { copiedNoteText } from "./match-text.ts";
import type { SessionPins } from "./pin-integration.ts";
import { parseQuery, ROLE_FILTERS, type RoleFilter, termPatterns } from "./query.ts";
import type { SyncProgress } from "./session-index.ts";

export type FinderScope = "current" | "all";

/**
 * How the picker closed on a hit: `open` jumps to it (Enter), `insert` puts
 * its text into the prompt editor (Alt-Enter).
 */
export interface FinderResult {
  action: "open" | "insert";
  hit: SearchHit;
}

export interface FinderOptions {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  /** Called once when the picker closes: with the chosen action, or undefined when cancelled. */
  done: (result: FinderResult | undefined) => void;
  /** The full, cleaned text of a hit; see readMatchText(). Rejects when it cannot be read. */
  readMatchText: (hit: SearchHit) => Promise<string>;
  /** Puts text on the system clipboard. Pi's copyToClipboard() in the extension. */
  copyToClipboard: (text: string) => Promise<void>;
  scope: FinderScope;
  initialQuery: string;
  current: CurrentSessionSearcher;
  pins?: SessionPins;
  /** Index access for the all-sessions scope. Undefined when the index cannot run. */
  index: { searcher: IndexSearcher; updater: IndexUpdater } | undefined;
  homeDirectory: string;
}

/** Results requested from the index per search. */
const INDEX_RESULT_LIMIT = 200;
/** Most index results per session, so one long session cannot fill the list. */
const INDEX_PER_SESSION_LIMIT = 20;
/** Most current-session results listed; the status line shows the full count. */
const CURRENT_RESULT_LIMIT = 500;
/** Wait after a keystroke before searching, so fast typing sends one search. */
const CURRENT_DEBOUNCE_MS = 30;
const INDEX_DEBOUNCE_MS = 120;
/** Least time between result refreshes while the index is being updated. */
const INDEX_REFRESH_MS = 1200;
/** Rows of context kept above the first match when a preview opens. */
const PREVIEW_CONTEXT_ROWS = 2;

const ROLE_FILTER_LABELS: Record<RoleFilter, string> = {
  all: "all",
  user: "user",
  assistant: "assistant",
  tools: "tools",
};

/** The inputs of one search. Results are only acted on while they match what is on screen. */
interface SearchRequest {
  queryText: string;
  roleFilter: RoleFilter;
  scope: FinderScope;
}

/** The hits of one session in the grouped all-sessions list. */
export interface SessionGroup {
  /** Session file, or session id for an unsaved session. */
  key: string;
  /** A hit of the group, for its session name, cwd, and file. */
  firstHit: SearchHit;
  hitCount: number;
  /** True when the search skipped further matches of this session. */
  capped: boolean;
  newestTimestamp: number;
}

export interface GroupedHits {
  /** The hits reordered group by group; hit order is kept inside a group. */
  hits: SearchHit[];
  /** Groups in list order: the group with the newest hit first. */
  groups: SessionGroup[];
}

/** One row of the result list: a session header, or a hit by its index in the hit list. */
type ListRow = { kind: "header"; group: SessionGroup } | { kind: "hit"; hitIndex: number };

function groupKey(hit: SearchHit): string {
  return hit.sessionFile ?? hit.sessionId;
}

/**
 * Groups hits by session. Groups are ordered by their newest hit, ties kept in
 * order of first appearance. `sessionsWithMore` holds the group keys of the
 * capped sessions: the session file, or the session id when there is no file.
 */
export function groupHitsBySession(
  hits: readonly SearchHit[],
  sessionsWithMore: readonly string[],
): GroupedHits {
  const capped = new Set(sessionsWithMore);
  const members = new Map<string, SearchHit[]>();
  for (const hit of hits) {
    const key = groupKey(hit);
    const list = members.get(key);
    if (list === undefined) {
      members.set(key, [hit]);
    } else {
      list.push(hit);
    }
  }
  const groups: Array<SessionGroup & { members: SearchHit[] }> = [];
  for (const [key, list] of members) {
    const first = list[0] as SearchHit;
    groups.push({
      key,
      firstHit: first,
      hitCount: list.length,
      capped: capped.has(key),
      newestTimestamp: Math.max(...list.map((hit) => hit.timestamp)),
      members: list,
    });
  }
  // Array.prototype.sort is stable, so equal ages keep their first-appearance order.
  groups.sort((left, right) => right.newestTimestamp - left.newestTimestamp);
  return {
    hits: groups.flatMap((group) => group.members),
    groups: groups.map(({ members: _members, ...group }) => group),
  };
}

/** The all-sessions results after the current session's hits replace the index's. */
export interface MergedHits {
  /** Newest first. */
  hits: SearchHit[];
  /** Group keys of the sessions with more matches than listed. */
  sessionsWithMore: string[];
}

/**
 * Replaces the index's hits of the open session with `current`, searched in
 * memory, so its newest messages show before the index has them and nothing
 * is listed twice. Both lists are newest first, and so is the merged list.
 * The index search already leaves out the open session's file; this also
 * drops an indexed copy of a session that has no file yet, found by its id.
 */
export function mergeCurrentSessionHits(
  indexHits: readonly SearchHit[],
  indexSessionsWithMore: readonly string[],
  current: Pick<CurrentSessionSearcher, "sessionKey" | "isSameSession">,
  currentOutcome: AllSessionsOutcome,
): MergedHits {
  const otherHits = indexHits.filter((hit) => !current.isSameSession(hit));
  const hits: SearchHit[] = [];
  let otherIndex = 0;
  for (const currentHit of currentOutcome.hits) {
    let other = otherHits[otherIndex];
    while (other !== undefined && other.timestamp >= currentHit.timestamp) {
      hits.push(other);
      otherIndex += 1;
      other = otherHits[otherIndex];
    }
    hits.push(currentHit);
  }
  hits.push(...otherHits.slice(otherIndex));

  const sessionsWithMore = indexSessionsWithMore.filter((key) => key !== current.sessionKey);
  if (currentOutcome.hasMore) {
    sessionsWithMore.push(current.sessionKey);
  }
  return { hits, sessionsWithMore };
}

function sameRequest(left: SearchRequest | undefined, right: SearchRequest): boolean {
  return (
    left !== undefined &&
    left.queryText === right.queryText &&
    left.roleFilter === right.roleFilter &&
    left.scope === right.scope
  );
}

export class FinderOverlay implements Component, Focusable {
  private readonly options: FinderOptions;
  private readonly input: Input;
  private scope: FinderScope;
  private roleFilter: RoleFilter = "all";
  private hits: SearchHit[] = [];
  /** What the list shows: hits, and session headers when the results are grouped. */
  private rows: ListRow[] = [];
  /** Row of each hit in `rows`, by hit index. */
  private rowOfHit: number[] = [];
  /** Session groups of the listed all-sessions results; empty for a flat list. */
  private groups: SessionGroup[] = [];
  /** The search that produced `hits`. Undefined until the first results arrive. */
  private resultsRequest: SearchRequest | undefined;
  /** The all-sessions search waiting for its reply. */
  private pendingRequest: SearchRequest | undefined;
  /** Increases with every search; replies from older searches are dropped. */
  private searchGeneration = 0;
  /** The query of the hit chosen with Enter, for finding it in the transcript. */
  private acceptedQueryText: string | undefined;
  /** True from the moment this picker starts or joins an index update until it ends. */
  private followingIndexUpdate = false;
  /** Shown once when Enter is pressed before the all-sessions results are current. */
  private enterNote: string | undefined;
  /** Outcome of the last copy or pin action, shown until the next key. */
  private actionNote: { text: string; failed: boolean } | undefined;
  /** Increases with every copy, so only the newest copy shows its outcome. */
  private copyGeneration = 0;
  private total = 0;
  private truncated = false;
  private fuzzy = false;
  private searching = false;
  private errorMessage: string | undefined;
  /** Index in `hits` of the selected hit. Headers are never selected. */
  private selected = 0;
  /** First visible row, as an index in `rows`. */
  private listTop = 0;
  private previewTop: number | undefined;
  private previewCache:
    | {
        key: string;
        width: number;
        lines: string[];
        firstMatchRow: number;
        /** `lines` inside the side borders, framed when first shown. */
        framed: Array<string | undefined>;
      }
    | undefined;
  /**
   * Framed list rows and unframed hit lines of the last render, keyed by
   * kind, hit or group key, selection, and age. Rows that leave the screen
   * are dropped on the next render.
   */
  private listRowCache = new Map<string, string>();
  /** Width and highlighted query the cached list rows were built for. */
  private listRowCacheContext = "";
  /** True when something on screen may have changed since the last render. */
  private dirty = true;
  /** The last rendered frame. Rendering returns it again while nothing changed. */
  private lastFrame:
    | { width: number; terminalRows: number; ages: string; lines: string[] }
    | undefined;
  private indexProgress: SyncProgress | undefined;
  private indexNote: string | undefined;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private lastIndexRefresh = 0;
  private stopListening: (() => void) | undefined;
  private closed = false;
  private listHeight = 5;
  private previewHeight = 5;
  private isFocused = false;

  constructor(options: FinderOptions) {
    this.options = options;
    this.scope = options.index === undefined ? "current" : options.scope;
    this.input = messageBrowserInput(options.initialQuery);
    if (this.scope === "all") {
      this.startIndexUpdate();
    }
    this.runSearch();
  }

  /**
   * The query that produced the chosen hit, used to find the message in the
   * transcript after Enter. Before a hit is chosen: the query of the results
   * on screen, else the typed text.
   */
  get queryText(): string {
    const raw = this.acceptedQueryText ?? this.resultsQueryText();
    const query = parseQuery(raw, Boolean(this.pins));
    // Transcript reveal only needs literal terms, not the optional pin filter.
    return query.pinnedOnly ? query.terms.map((term) => `"${term}"`).join(" ") : raw;
  }

  private get pins(): SessionPins | undefined {
    return this.scope === "current" ? this.options.pins : undefined;
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.dirty = true;
    this.isFocused = value;
    this.input.focused = value;
  }

  // ---------------------------------------------------------------------------
  // Searching

  private scheduleSearch(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
    }
    const delay = this.scope === "current" ? CURRENT_DEBOUNCE_MS : INDEX_DEBOUNCE_MS;
    this.searchTimer = setTimeout(() => {
      this.searchTimer = undefined;
      this.runSearch();
    }, delay);
  }

  /** What a search started now would use. */
  private currentRequest(): SearchRequest {
    return { queryText: this.input.getValue(), roleFilter: this.roleFilter, scope: this.scope };
  }

  /**
   * True when the listed results belong to the query, role filter, and scope
   * on screen, and no search for newer input is due. A refresh of the same
   * query while the index grows does not make them outdated.
   */
  private resultsAreCurrent(): boolean {
    return (
      this.searchTimer === undefined && sameRequest(this.resultsRequest, this.currentRequest())
    );
  }

  /** Runs a debounced search now instead of waiting for its timer. */
  private flushScheduledSearch(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
      this.runSearch();
    } else {
      const request = this.currentRequest();
      if (
        !sameRequest(this.resultsRequest, request) &&
        !(this.searching && sameRequest(this.pendingRequest, request))
      ) {
        this.runSearch();
      }
    }
  }

  private runSearch(): void {
    if (this.closed) {
      return;
    }
    this.searchGeneration += 1;
    const generation = this.searchGeneration;
    const request = this.currentRequest();
    this.errorMessage = undefined;
    this.enterNote = undefined;
    if (request.scope === "current") {
      const outcome = this.options.current.search(
        request.queryText,
        request.roleFilter,
        CURRENT_RESULT_LIMIT,
        Date.now(),
        this.pins?.ids,
      );
      this.searching = false;
      this.showResults(request, outcome.hits, outcome.total, false, outcome.fuzzy);
      return;
    }

    const index = this.options.index;
    if (index === undefined) {
      return;
    }
    this.searching = true;
    this.pendingRequest = request;
    this.requestRender();
    // Only the newest search may change the list, whether it succeeds or fails.
    const isLatest = (): boolean => !this.closed && generation === this.searchGeneration;
    // One clock reading for both sources, so since: and until: agree between them.
    const now = Date.now();
    index.searcher
      .search(
        request.queryText,
        request.roleFilter,
        INDEX_RESULT_LIMIT,
        INDEX_PER_SESSION_LIMIT,
        now,
        // Its hits are searched in memory below, so the index's limit goes to other sessions.
        this.options.current.sessionFile,
      )
      .then(
        (reply) => {
          // undefined means a newer search replaced this one inside the searcher.
          if (reply === undefined || !isLatest()) {
            return;
          }
          this.searching = false;
          // Searched now, not when the index replied, so the open session is as fresh as possible.
          const currentOutcome = this.options.current.searchForAllSessions(
            request.queryText,
            request.roleFilter,
            INDEX_PER_SESSION_LIMIT,
            now,
          );
          const merged = mergeCurrentSessionHits(
            reply.hits,
            reply.sessionsWithMore,
            this.options.current,
            currentOutcome,
          );
          this.showResults(
            request,
            merged.hits,
            merged.hits.length,
            reply.truncated,
            false,
            merged.sessionsWithMore,
          );
        },
        (error: unknown) => {
          if (!isLatest()) {
            return;
          }
          this.searching = false;
          this.errorMessage = `Index search failed: ${error instanceof Error ? error.message : String(error)}`;
          this.showResults(request, [], 0, false, false);
        },
      );
  }

  private showResults(
    request: SearchRequest,
    hits: SearchHit[],
    total: number,
    truncated: boolean,
    fuzzy: boolean,
    sessionsWithMore: readonly string[] = [],
  ): void {
    const previous = this.hits[this.selected];
    this.resultsRequest = request;
    this.enterNote = undefined;
    this.setHits(hits, request.scope === "all", sessionsWithMore);
    this.total = total;
    this.truncated = truncated;
    this.fuzzy = fuzzy;
    let nextSelected = 0;
    if (previous !== undefined) {
      const key = hitKey(previous);
      const kept = this.hits.findIndex((hit) => hitKey(hit) === key);
      nextSelected = kept >= 0 ? kept : 0;
    }
    this.select(nextSelected);
    this.requestRender();
  }

  /**
   * Lists `hits`: grouped by session with a header row per group for the
   * all-sessions scope, flat otherwise.
   */
  private setHits(hits: SearchHit[], grouped: boolean, sessionsWithMore: readonly string[]): void {
    // A refresh can change a hit's text or branch, or a group's count, under the same key.
    this.listRowCache.clear();
    this.dirty = true;
    this.rows = [];
    this.rowOfHit = [];
    if (!grouped) {
      this.hits = hits;
      this.groups = [];
      for (let hitIndex = 0; hitIndex < hits.length; hitIndex += 1) {
        this.rowOfHit.push(this.rows.length);
        this.rows.push({ kind: "hit", hitIndex });
      }
      return;
    }
    const grouping = groupHitsBySession(hits, sessionsWithMore);
    this.hits = grouping.hits;
    this.groups = grouping.groups;
    let hitIndex = 0;
    for (const group of grouping.groups) {
      this.rows.push({ kind: "header", group });
      for (let member = 0; member < group.hitCount; member += 1) {
        this.rowOfHit.push(this.rows.length);
        this.rows.push({ kind: "hit", hitIndex });
        hitIndex += 1;
      }
    }
  }

  /**
   * Starts an index update, or joins the one already running (for example the
   * startup update), so progress shows and results refresh when it ends.
   */
  private startIndexUpdate(): void {
    const index = this.options.index;
    if (index === undefined || this.followingIndexUpdate) {
      return;
    }
    this.followingIndexUpdate = true;
    if (this.stopListening === undefined) {
      this.stopListening = index.updater.onProgress((progress) => {
        const shownBefore = this.indexStatusText();
        this.indexProgress = progress;
        if (progress.changed) {
          this.scheduleIndexRefresh();
        }
        // Progress arrives once per file; render only when the status line changes.
        if (this.indexStatusText() !== shownBefore) {
          this.requestRender();
        }
      });
    }
    this.indexProgress = index.updater.progress;
    this.indexNote = undefined;
    index.updater.update().then(
      (summary) => {
        this.followingIndexUpdate = false;
        this.indexProgress = undefined;
        if (summary.failed > 0) {
          this.indexNote = `${summary.failed} file(s) could not be indexed`;
        }
        if (summary.updated > 0 || summary.removed > 0) {
          this.scheduleIndexRefresh(true);
        }
        this.requestRender();
      },
      (error: unknown) => {
        this.followingIndexUpdate = false;
        this.indexProgress = undefined;
        this.indexNote = `index update failed: ${error instanceof Error ? error.message : String(error)}`;
        this.requestRender();
      },
    );
  }

  /** Refreshes all-sessions results as new index data lands, at most every INDEX_REFRESH_MS. */
  private scheduleIndexRefresh(immediate = false): void {
    if (this.scope !== "all" || this.closed || this.refreshTimer !== undefined) {
      return;
    }
    const wait = immediate ? 0 : Math.max(0, this.lastIndexRefresh + INDEX_REFRESH_MS - Date.now());
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.lastIndexRefresh = Date.now();
      if (this.searchTimer === undefined) {
        this.runSearch();
      }
    }, wait);
  }

  // ---------------------------------------------------------------------------
  // Input

  handleInput(data: string): void {
    const { keybindings } = this.options;
    this.dirty = true;
    this.actionNote = undefined;
    if (
      matchesKey(data, "escape") ||
      matchesKey(data, "ctrl+c") ||
      keybindings.matches(data, "tui.select.cancel")
    ) {
      this.close(undefined);
      return;
    }
    const action = messageBrowserAction(data);
    if (this.pins && (data === "\x1bp" || matchesKey(data, "alt+p"))) {
      this.togglePin(this.pins);
      return;
    }
    // Before Enter, so Alt-Enter never counts as a plain Enter.
    if (matchesKey(data, "alt+enter")) {
      this.accept("insert");
      this.requestRender();
      return;
    }
    if (matchesKey(data, "enter") || keybindings.matches(data, "tui.select.confirm")) {
      this.accept("open");
      this.requestRender();
      return;
    }
    // Pi's copy key, the one /tree uses to copy the selected message (Ctrl-X by default).
    if (action === "copy" || keybindings.matches(data, "app.message.copy")) {
      this.copySelected();
      this.requestRender();
      return;
    }
    if (
      action === "up" ||
      matchesKey(data, "ctrl+p") ||
      matchesKey(data, "ctrl+k") ||
      keybindings.matches(data, "tui.select.up")
    ) {
      this.select(this.selected - 1);
    } else if (
      action === "down" ||
      matchesKey(data, "ctrl+n") ||
      matchesKey(data, "ctrl+j") ||
      keybindings.matches(data, "tui.select.down")
    ) {
      this.select(this.selected + 1);
    } else if (matchesKey(data, "pageUp") || keybindings.matches(data, "tui.select.pageUp")) {
      this.selectPage(-1);
    } else if (matchesKey(data, "pageDown") || keybindings.matches(data, "tui.select.pageDown")) {
      this.selectPage(1);
    } else if (matchesKey(data, "ctrl+u")) {
      this.scrollPreview(-Math.max(1, Math.floor(this.previewHeight / 2)));
    } else if (matchesKey(data, "ctrl+d")) {
      this.scrollPreview(Math.max(1, Math.floor(this.previewHeight / 2)));
    } else if (matchesKey(data, "shift+tab")) {
      this.cycleRoleFilter(-1);
    } else if (matchesKey(data, "tab")) {
      this.cycleRoleFilter(1);
    } else if (matchesKey(data, "ctrl+s")) {
      this.toggleScope();
    } else {
      if (editMessageQuery(this.input, data) !== undefined) {
        this.scheduleSearch();
      }
    }
    this.requestRender();
  }

  /**
   * Closes on the selected row with `action`, but never on one from outdated
   * results. A search the debounce still holds runs first. The current session
   * searches at once, so its fresh selection is used; an all-sessions search
   * answers later, so the key waits for it and must be pressed again.
   */
  private accept(action: FinderResult["action"]): void {
    if (!this.resultsAreCurrent()) {
      this.flushScheduledSearch();
      if (!this.resultsAreCurrent()) {
        this.enterNote =
          action === "open"
            ? "results are updating; press Enter again"
            : "results are updating; press Alt-Enter again";
        return;
      }
    }
    const hit = this.hits[this.selected];
    if (hit !== undefined) {
      this.acceptedQueryText = this.resultsRequest?.queryText;
      this.close({ action, hit });
    }
  }

  private togglePin(pins: SessionPins): void {
    this.flushScheduledSearch();
    const hit = this.hits[this.selected];
    if (!hit || !this.resultsAreCurrent() || !this.options.current.owns(hit)) return;
    try {
      pins.toggle(hit.entryId);
      this.runSearch();
      this.actionNote = { text: pins.ids.has(hit.entryId) ? "Pinned" : "Unpinned", failed: false };
    } catch {
      this.actionNote = { text: "Could not update pin", failed: true };
    }
    this.requestRender();
  }

  /**
   * Copies the full text of the selected match and keeps the picker open. The
   * status line then says how much was copied, or why copying failed.
   */
  private copySelected(): void {
    const hit = this.hits[this.selected];
    if (hit === undefined) {
      return;
    }
    this.copyGeneration += 1;
    const generation = this.copyGeneration;
    const show = (note: { text: string; failed: boolean }): void => {
      if (!this.closed && generation === this.copyGeneration) {
        this.actionNote = note;
        this.requestRender();
      }
    };
    this.options
      .readMatchText(hit)
      .then(async (text) => {
        await this.options.copyToClipboard(text);
        return text;
      })
      .then(
        (text) => show({ text: copiedNoteText(text), failed: false }),
        (error: unknown) =>
          show({
            text: `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
            failed: true,
          }),
      );
  }

  /**
   * Selects the hit with index `index` in `hits`, clamped to the list, and
   * scrolls so its row stays visible. The group's header is kept in view too
   * while it fits on screen with the selected row.
   */
  private select(index: number): void {
    this.dirty = true;
    const last = this.hits.length - 1;
    const next = last < 0 ? 0 : Math.max(0, Math.min(last, index));
    if (next !== this.selected) {
      this.previewTop = undefined;
    }
    this.selected = next;
    const row = this.rowOfHit[next] ?? 0;
    if (row < this.listTop) {
      this.listTop = row;
    } else if (row >= this.listTop + this.listHeight) {
      this.listTop = row - this.listHeight + 1;
    }
    const headerRow = this.headerRowAbove(row);
    if (headerRow !== undefined && headerRow < this.listTop && row - headerRow < this.listHeight) {
      this.listTop = headerRow;
    }
    this.listTop = Math.max(
      0,
      Math.min(this.listTop, Math.max(0, this.rows.length - this.listHeight)),
    );
  }

  /** Row of the header of the group that holds `row`. Undefined in a flat list. */
  private headerRowAbove(row: number): number | undefined {
    for (let index = row; index >= 0; index -= 1) {
      if (this.rows[index]?.kind === "header") {
        return index;
      }
    }
    return undefined;
  }

  /**
   * Moves the selection one page of rows up or down. Landing on a header
   * selects the first hit below it, so headers are never selected.
   */
  private selectPage(direction: 1 | -1): void {
    if (this.rows.length === 0) {
      return;
    }
    const currentRow = this.rowOfHit[this.selected] ?? 0;
    let target = Math.max(
      0,
      Math.min(this.rows.length - 1, currentRow + direction * this.listHeight),
    );
    let row = this.rows[target];
    while (row !== undefined && row.kind === "header") {
      target += 1;
      row = this.rows[target];
    }
    if (row !== undefined) {
      this.select(row.hitIndex);
    }
  }

  private scrollPreview(rows: number): void {
    const preview = this.previewCache;
    if (preview === undefined) {
      return;
    }
    const current = this.previewTop ?? this.initialPreviewTop(preview.firstMatchRow);
    const maxTop = Math.max(0, preview.lines.length - this.previewHeight);
    this.previewTop = Math.max(0, Math.min(maxTop, current + rows));
  }

  private cycleRoleFilter(step: number): void {
    const position = ROLE_FILTERS.indexOf(this.roleFilter);
    const next = (position + step + ROLE_FILTERS.length) % ROLE_FILTERS.length;
    this.roleFilter = ROLE_FILTERS[next] ?? "all";
    this.runSearch();
  }

  private toggleScope(): void {
    if (this.options.index === undefined) {
      this.errorMessage = "The all-sessions index is not available.";
      return;
    }
    this.scope = this.scope === "current" ? "all" : "current";
    this.setHits([], false, []);
    this.total = 0;
    this.truncated = false;
    this.resultsRequest = undefined;
    this.selected = 0;
    this.listTop = 0;
    this.previewTop = undefined;
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    if (this.scope === "all") {
      // Joins an update that is already running, such as the startup one.
      this.startIndexUpdate();
    }
    this.runSearch();
  }

  private close(result: FinderResult | undefined): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.dispose();
    this.options.done(result);
  }

  dispose(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.stopListening?.();
    this.stopListening = undefined;
  }

  /** Marks the screen as changed and asks Pi to render it. */
  private requestRender(): void {
    this.dirty = true;
    if (!this.closed) {
      this.options.tui.requestRender();
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering

  /** Pi calls this when the theme changes. Cached rows hold styled text, so drop them. */
  invalidate(): void {
    this.previewCache = undefined;
    this.listRowCache.clear();
    this.lastFrame = undefined;
    this.dirty = true;
    this.input.invalidate();
  }

  /**
   * Returns the last frame again while nothing changed, so idle frames and
   * keys that change nothing cost no formatting. Otherwise rebuilds the frame
   * around cached list rows and preview lines.
   */
  render(width: number): string[] {
    const terminalRows = this.options.tui.terminal.rows;
    const last = this.lastFrame;
    if (
      !this.dirty &&
      last !== undefined &&
      last.width === width &&
      last.terminalRows === terminalRows &&
      // Ages count up while the picker is open.
      last.ages === this.visibleAgesText(Date.now())
    ) {
      return last.lines;
    }

    const { theme } = this.options;
    const inner = Math.max(10, width - 4);
    const totalHeight = Math.max(12, Math.floor(terminalRows * 0.8));
    // Rows used by borders, the prompt, separators, and the hint line.
    const fixedRows = 7;
    const flexible = Math.max(6, totalHeight - fixedRows);
    const layout = messagePaneLayout(inner, 56);
    const split = layout.split && this.scope === "current";
    this.listHeight = split ? flexible + 1 : Math.max(3, Math.floor(flexible * 0.45));
    if (!split && this.pins)
      this.listHeight = Math.min(this.listHeight, Math.max(1, this.rows.length));
    this.previewHeight = split ? flexible : Math.max(3, flexible - this.listHeight);
    this.select(this.selected);

    const border = (text: string): string => theme.fg("border", text);
    const side = border("│");
    const row = (content: string): string => framedRow(content, inner, side);
    const rule = (label: string): string => {
      const title = label === "" ? "" : ` ${label} `;
      const fitted = truncateToWidth(title, inner);
      return border(`├─${fitted}${"─".repeat(Math.max(0, inner - visibleWidth(fitted)))}─┤`);
    };

    const now = Date.now();
    const lines: string[] = [];
    const title = truncateToWidth(` ${this.titleText()} `, inner);
    lines.push(border(`╭─${title}${"─".repeat(Math.max(0, inner - visibleWidth(title)))}─╮`));
    lines.push(row(this.input.render(inner)[0] ?? ""));
    lines.push(rule(this.statusText()));
    if (split) {
      const list = this.renderList(layout.listWidth, "", now);
      const preview = [this.previewTitle(), ...this.renderPreview(layout.previewWidth, "")];
      lines.push(...messageColumns(list, preview, layout, border(" │ "), this.listHeight).map(row));
    } else {
      lines.push(...this.renderList(inner, side, now));
      lines.push(rule(this.previewTitle()));
      lines.push(...this.renderPreview(inner, side));
    }
    lines.push(rule(""));
    lines.push(row(theme.fg("dim", this.hintText())));
    lines.push(border(`╰${"─".repeat(inner + 2)}╯`));
    this.dirty = false;
    this.lastFrame = { width, terminalRows, ages: this.visibleAgesText(now), lines };
    return lines;
  }

  private titleText(): string {
    const { theme } = this.options;
    const scope = this.scope === "current" ? "Find in this session" : "Find in all sessions";
    const role =
      this.roleFilter === "all"
        ? ""
        : theme.fg("warning", ` [${ROLE_FILTER_LABELS[this.roleFilter]}]`);
    return `${theme.fg("accent", theme.bold(scope))}${role}`;
  }

  /** The index part of the status line, or undefined when it shows none. */
  private indexStatusText(): string | undefined {
    if (this.scope !== "all") {
      return undefined;
    }
    if (this.indexProgress !== undefined) {
      return `indexing ${this.indexProgress.done}/${this.indexProgress.total}`;
    }
    return this.indexNote;
  }

  private statusText(): string {
    const { theme } = this.options;
    const parts: string[] = [];
    if (this.errorMessage !== undefined) {
      parts.push(theme.fg("error", this.errorMessage));
    } else if (this.searching && this.hits.length === 0) {
      parts.push("searching…");
    } else {
      parts.push(
        matchCountText(
          this.hits.length,
          this.total,
          this.truncated,
          this.groups.length > 0 ? this.groups.length : undefined,
        ),
      );
      if (this.fuzzy) {
        parts.push(theme.fg("warning", "fuzzy"));
      }
      if (this.searching) {
        parts.push("searching…");
      }
    }
    if (this.enterNote !== undefined) {
      parts.push(theme.fg("warning", this.enterNote));
    }
    if (this.actionNote !== undefined) {
      parts.push(theme.fg(this.actionNote.failed ? "error" : "success", this.actionNote.text));
    }
    const typedQuery = parseQuery(this.input.getValue(), Boolean(this.pins));
    if (typedQuery.pinnedOnly) parts.push("★ pinned");
    // An unreadable since: or until: is ignored; say so instead of matching nothing.
    for (const note of typedQuery.invalidFilterNotes ?? []) {
      parts.push(theme.fg("warning", note));
    }
    if (this.scope === "current" && typedQuery.cwd !== undefined) {
      parts.push(theme.fg("warning", "cwd: applies only to all sessions (^s)"));
    }
    const indexStatus = this.indexStatusText();
    if (indexStatus !== undefined) {
      parts.push(indexStatus);
    }
    return theme.fg("muted", parts.join(" · "));
  }

  private hintText(): string {
    if (this.pins) return "Alt+P pin/unpin · Tab role · ^S scope · ↵ open · ^X copy";
    return "↑↓ move · tab role · ^s scope · ^u/^d preview · enter open · alt+enter insert · ^x copy · esc close";
  }

  private highlight = (part: string): string => {
    const { theme } = this.options;
    return theme.fg("warning", theme.bold(part));
  };

  /** The newest timestamp a visible list row shows an age for: a hit's, or a header's newest. */
  private rowTimestamp(listRow: ListRow | undefined): number | undefined {
    if (listRow?.kind === "header") {
      return listRow.group.newestTimestamp;
    }
    return listRow === undefined ? undefined : this.hits[listRow.hitIndex]?.timestamp;
  }

  /** The ages the visible list rows show at `now`, joined, to tell when one changes. */
  private visibleAgesText(now: number): string {
    const ages: string[] = [];
    for (let offset = 0; offset < this.listHeight; offset += 1) {
      const timestamp = this.rowTimestamp(this.rows[this.listTop + offset]);
      ages.push(timestamp === undefined ? "" : relativeAge(timestamp, now));
    }
    return ages.join("|");
  }

  /**
   * The visible list rows, framed. A row is formatted only when it was not on
   * screen in the last render with the same selection state and age.
   */
  private renderList(width: number, side: string, now: number): string[] {
    const { theme } = this.options;
    const context = `${width}|${this.resultsQueryText()}`;
    if (context !== this.listRowCacheContext) {
      this.listRowCache.clear();
      this.listRowCacheContext = context;
    }
    const previous = this.listRowCache;
    const kept = new Map<string, string>();
    const cached = (key: string, build: () => string): string => {
      const text = kept.get(key) ?? previous.get(key) ?? build();
      kept.set(key, text);
      return text;
    };
    let patterns: RegExp[] | undefined;
    const rows: string[] = [];

    for (let offset = 0; offset < this.listHeight; offset += 1) {
      const listRow = this.rows[this.listTop + offset];
      if (listRow?.kind === "header") {
        const { group } = listRow;
        const age = relativeAge(group.newestTimestamp, now);
        rows.push(
          cached(`header|${group.key}|${age}`, () =>
            framedRow(this.renderGroupHeader(group, width, now), width, side),
          ),
        );
        continue;
      }
      const index = listRow?.hitIndex ?? -1;
      const hit = this.hits[index];
      if (hit === undefined) {
        const noMatches = offset === 0 && this.hits.length === 0 && !this.searching;
        rows.push(
          cached(noMatches ? "no-matches" : "blank", () =>
            framedRow(noMatches ? theme.fg("dim", "  no matches") : "", width, side),
          ),
        );
        continue;
      }
      const isSelected = index === this.selected;
      const key = hitKey(hit);
      const age = relativeAge(hit.timestamp, now);
      // The line without its marker is kept too, so moving the selection reuses it.
      const line = cached(`line|${key}|${age}`, () => {
        patterns ??= this.highlightPatterns();
        return this.hitLine(hit, age, patterns, width);
      });
      rows.push(
        cached(`row|${key}|${isSelected ? "selected" : ""}|${age}`, () => {
          const marker = isSelected ? theme.fg("accent", "▸ ") : "  ";
          let fitted = truncateToWidth(`${marker}${line}`, width);
          if (isSelected) {
            fitted = selectedRow(
              theme,
              fitted + " ".repeat(Math.max(0, width - visibleWidth(fitted))),
            );
          }
          return framedRow(fitted, width, side);
        }),
      );
    }
    this.listRowCache = kept;
    return rows;
  }

  /** A hit's list row after its two-column selection marker, before truncation. */
  private hitLine(hit: SearchHit, age: string, patterns: RegExp[], width: number): string {
    const { theme } = this.options;
    const starred = this.pins?.ids.has(hit.entryId);
    const star = this.pins ? (starred ? theme.fg("warning", "★ ") : "  ") : "";
    const roleWidth = this.pins ? 11 : 13;
    const role = truncateToWidth(kindLabel(hit), roleWidth, "…", true);

    const metaParts: string[] = [];
    if (!hit.onActiveBranch) {
      metaParts.push("branch");
    }
    // The session label is in the group header, so the snippet gets its width.
    metaParts.push(age.padStart(3));
    const meta = metaParts.join("  ");

    const snippetWidth = Math.max(
      4,
      width - 2 - roleWidth - visibleWidth(star) - 1 - visibleWidth(meta) - 2,
    );
    const snippet = snippetLine(hit.text, patterns, snippetWidth, this.highlight);
    const gap = " ".repeat(Math.max(1, snippetWidth - visibleWidth(snippet) + 1));
    const roleColored = theme.fg(roleColor(hit.kind), role);
    return `${star}${roleColored} ${snippet}${gap}${theme.fg("dim", meta)}`;
  }

  /** A session header row; never selected. */
  private renderGroupHeader(group: SessionGroup, width: number, now: number): string {
    const { theme } = this.options;
    const hit = group.firstHit;
    const isCurrentSession = this.options.current.isSameSession(hit);
    const text = sessionGroupHeaderText(
      {
        label: sessionLabel(hit, this.options.homeDirectory),
        hitCount: group.hitCount,
        capped: group.capped,
        newestTimestamp: group.newestTimestamp,
        isCurrentSession,
      },
      width,
      now,
    );
    return theme.bold(theme.fg(isCurrentSession ? "accent" : "muted", text));
  }

  /** The query of the listed results; highlights follow it, not text typed since. */
  private resultsQueryText(): string {
    return this.resultsRequest?.queryText ?? this.input.getValue();
  }

  private highlightPatterns(): RegExp[] {
    return termPatterns(parseQuery(this.resultsQueryText(), Boolean(this.pins)));
  }

  private previewTitle(): string {
    const { theme } = this.options;
    const hit = this.hits[this.selected];
    if (hit === undefined) {
      return "";
    }
    const parts = [kindLabel(hit)];
    if (hit.timestamp > 0) {
      parts.push(new Date(hit.timestamp).toLocaleString());
    }
    if (this.scope === "all") {
      parts.push(sessionLabel(hit, this.options.homeDirectory));
    }
    if (!hit.onActiveBranch) {
      parts.push("on another branch");
    }
    return theme.fg("muted", parts.join(" · "));
  }

  /** The visible preview rows, framed. Each wrapped line is framed once, when first shown. */
  private renderPreview(width: number, side: string): string[] {
    const blank = framedRow("", width, side);
    const hit = this.hits[this.selected];
    if (hit === undefined) {
      return Array.from({ length: this.previewHeight }, () => blank);
    }
    const key = `${hitKey(hit)}|${this.resultsQueryText()}`;
    if (
      this.previewCache === undefined ||
      this.previewCache.key !== key ||
      this.previewCache.width !== width
    ) {
      const patterns = this.highlightPatterns();
      const built = previewLines(hit, patterns, width, this.highlight);
      this.previewCache = {
        key,
        width,
        lines: built.lines,
        firstMatchRow: built.firstMatchRow,
        framed: [],
      };
    }
    const preview = this.previewCache;
    const maxTop = Math.max(0, preview.lines.length - this.previewHeight);
    const top = Math.min(maxTop, this.previewTop ?? this.initialPreviewTop(preview.firstMatchRow));
    const rows: string[] = [];
    for (
      let index = top;
      index < Math.min(preview.lines.length, top + this.previewHeight);
      index++
    ) {
      let framed = preview.framed[index];
      if (framed === undefined) {
        framed = framedRow(preview.lines[index] as string, width, side);
        preview.framed[index] = framed;
      }
      rows.push(framed);
    }
    while (rows.length < this.previewHeight) {
      rows.push(blank);
    }
    return rows;
  }

  private initialPreviewTop(firstMatchRow: number): number {
    return Math.max(0, firstMatchRow - PREVIEW_CONTEXT_ROWS);
  }
}

/**
 * Status text for the result count: "3 matches", "200+ matches" when the
 * index stopped early, or "showing 500 of 812 matches" when the list is capped.
 * With `sessions`, the grouped list adds where they are: "86 matches in 7 sessions".
 */
export function matchCountText(
  listed: number,
  total: number,
  truncated: boolean,
  sessions?: number,
): string {
  const where =
    sessions === undefined ? "" : ` in ${sessions} ${sessions === 1 ? "session" : "sessions"}`;
  if (truncated) {
    return `${listed}+ matches${where}`;
  }
  const noun = total === 1 ? "match" : "matches";
  if (listed < total) {
    return `showing ${listed} of ${total} ${noun}${where}`;
  }
  return `${total} ${noun}${where}`;
}

/** `content` inside the side borders, cut or padded to `inner` columns. */
function framedRow(content: string, inner: number, side: string): string {
  if (!side) return content;
  const fitted = truncateToWidth(content, inner);
  const padding = " ".repeat(Math.max(0, inner - visibleWidth(fitted)));
  return `${side} ${fitted}${padding} ${side}`;
}

/**
 * Paints the selected row. Truncation inserts full style resets, which would
 * end the background early, so the background is applied again after each one.
 */
function selectedRow(theme: Theme, line: string): string {
  const background = theme.getBgAnsi("selectedBg");
  return theme.bg("selectedBg", line.replaceAll("\u001b[0m", `\u001b[0m${background}`));
}

function roleColor(kind: SearchHit["kind"]): "accent" | "success" | "muted" | "warning" {
  switch (kind) {
    case "user":
      return "accent";
    case "assistant":
      return "success";
    case "shell":
      return "warning";
    default:
      return "muted";
  }
}
