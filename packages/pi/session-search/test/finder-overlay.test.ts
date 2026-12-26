import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { CurrentSessionSearcher } from "../src/current-session-search.ts";
import {
  FinderOverlay,
  type FinderResult,
  groupHitsBySession,
  matchCountText,
} from "../src/finder-overlay.ts";
import type { SearchHit } from "../src/hits.ts";
import type { IndexSearchReply } from "../src/index-client.ts";
import { readMatchText } from "../src/match-text.ts";
import type { SessionPins } from "../src/pin-integration.ts";
import type { RoleFilter } from "../src/query.ts";
import type { SyncProgress, SyncSummary } from "../src/session-index.ts";
import { assistantEntry, userEntry } from "./fixtures.ts";

const plainTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  getBgAnsi: (_color: string) => "",
};

const KEYS = {
  up: "\u001b[A",
  down: "\u001b[B",
  pageUp: "\u001b[5~",
  pageDown: "\u001b[6~",
  tab: "\t",
  enter: "\r",
  escape: "\u001b",
  ctrlS: "\u0013",
  backspace: "\u007f",
  lineEnd: "\u0005",
};

/** Stands in for the index: its update ends at once with `summary`, and its searches find nothing. */
function finishedIndex(summary: SyncSummary): unknown {
  return {
    searcher: {
      search: () => Promise.resolve({ hits: [], truncated: false, sessionsWithMore: [] }),
    },
    updater: {
      isRunning: false,
      progress: undefined,
      onProgress: () => () => {},
      update: () => Promise.resolve(summary),
    },
  };
}

/** Opens on the current session, or on all sessions when `indexSummary` gives the index update's outcome. */
function makeOverlay(
  initialQuery: string,
  indexSummary?: SyncSummary,
): ReturnType<typeof makeOverlayWith> {
  return makeOverlayWith({
    initialQuery,
    scope: indexSummary === undefined ? "current" : "all",
    index: indexSummary === undefined ? undefined : finishedIndex(indexSummary),
  });
}

function makeOverlayWith(setup: {
  initialQuery: string;
  scope: "current" | "all";
  index: unknown;
  entries?: unknown[];
  pins?: SessionPins;
  copyToClipboard?: (text: string) => Promise<void>;
  /** The open session's file; pass `null` for a session without a file. Default /tmp/s.jsonl. */
  sessionFile?: string | null;
  cwd?: string;
}): {
  overlay: FinderOverlay;
  /** The hit the picker closed on, undefined when cancelled, or "open" while it is open. */
  result: () => SearchHit | undefined | "open";
  /** What the picker closed with, or "open" while it is open. */
  closedWith: () => FinderResult | undefined | "open";
} {
  let outcome: FinderResult | undefined | "open" = "open";
  const entries = setup.entries ?? [
    userEntry("u1", null, "Explain the index worker"),
    assistantEntry("a1", "u1", "The index worker runs SQLite off the main thread.", [
      { name: "bash", arguments: { command: "ls worker" } },
    ]),
    userEntry("u2", "a1", "And the picker?"),
  ];
  const current = new CurrentSessionSearcher({
    sessionFile: setup.sessionFile === null ? undefined : (setup.sessionFile ?? "/tmp/s.jsonl"),
    sessionId: "s",
    cwd: setup.cwd ?? "/work",
    entries,
    activeEntryIds: new Set(entries.map((entry) => (entry as { id: string }).id)),
  });
  const overlay = new FinderOverlay({
    tui: { terminal: { rows: 30 }, requestRender() {} } as never,
    theme: plainTheme as never,
    keybindings: { matches: () => false } as never,
    done: (closed) => {
      outcome = closed;
    },
    readMatchText: (hit) => readMatchText(hit, { current, index: undefined }),
    copyToClipboard: setup.copyToClipboard ?? (() => Promise.resolve()),
    scope: setup.scope,
    pins: setup.pins,
    initialQuery: setup.initialQuery,
    current,
    index: setup.index as never,
    homeDirectory: "/home/me",
  });
  return {
    overlay,
    result: () => (outcome === "open" || outcome === undefined ? outcome : outcome.hit),
    closedWith: () => outcome,
  };
}

describe("FinderOverlay", () => {
  it("pins a whole entry, not its individual text and tool matches, without closing", () => {
    const ids = new Set<string>();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "worker",
      scope: "current",
      index: undefined,
      pins: {
        ids,
        toggle(id) {
          ids.add(id);
        },
      },
    });
    overlay.handleInput(KEYS.down);
    overlay.handleInput("\x10");
    overlay.handleInput("\x1bp");
    expect([...ids]).toStrictEqual(["a1"]);
    expect(result()).toBe("open");
    expect(overlay.render(120).filter((line) => line.includes("★"))).toHaveLength(2);
    overlay.dispose();
  });

  it("updates is:pinned immediately and keeps filter tokens out of transcript reveal", () => {
    const ids = new Set(["a1", "u1"]);
    const { overlay } = makeOverlayWith({
      initialQuery: "is:pinned index",
      scope: "current",
      index: undefined,
      pins: {
        ids,
        toggle(id) {
          ids.delete(id);
        },
      },
    });
    overlay.handleInput("\x1b[112;3u");
    expect([...ids]).toStrictEqual(["u1"]);
    const frame = overlay.render(100).join("\n");
    expect(frame).toMatch(/1 match/);
    expect(frame).not.toMatch(/SQLite/);
    overlay.handleInput(KEYS.enter);
    expect(overlay.queryText).toBe('"index"');
  });

  it("does not advertise or activate pin controls in /find-all", () => {
    const { overlay } = makeOverlayWith({
      initialQuery: "",
      scope: "all",
      index: finishedIndex(EMPTY_SUMMARY),
      pins: {
        ids: new Set(["u1"]),
        toggle() {
          expect.fail("cross-session toggle");
        },
      },
    });
    overlay.handleInput("\x1bp");
    const frame = overlay.render(160).join("\n");
    expect(frame).toMatch(/Find in all sessions/);
    expect(frame).not.toMatch(/alt\+p|★|Could not update pin/);
    overlay.dispose();
  });

  it("renders every line within the given width", () => {
    const { overlay } = makeOverlay("worker");
    for (const width of [60, 100, 160]) {
      const lines = overlay.render(width);
      expect(lines.length).toBeGreaterThanOrEqual(14);
      for (const line of lines) {
        expect(
          visibleWidth(line),
          `line wider than ${width}: ${JSON.stringify(line)}`,
        ).toBeLessThanOrEqual(width);
      }
    }
    overlay.dispose();
  });

  it("shows the match count and opens the selected hit with Enter", () => {
    const { overlay, result } = makeOverlay("worker");
    expect(overlay.render(100).join("\n")).toMatch(/3 matches/u);
    overlay.handleInput(KEYS.down);
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("a1");
    expect(overlay.queryText).toBe("worker");
  });

  it("cycles the role filter with Tab", () => {
    const { overlay } = makeOverlay("worker");
    overlay.handleInput(KEYS.tab);
    const text = overlay.render(100).join("\n");
    expect(text).toMatch(/\[user\]/u);
    expect(text).toMatch(/1 match\b/u);
    overlay.dispose();
  });

  it("stays in the current scope when no index is available", () => {
    const { overlay } = makeOverlay("worker");
    overlay.handleInput(KEYS.ctrlS);
    const text = overlay.render(100).join("\n");
    expect(text).toMatch(/Find in this session/u);
    expect(text).toMatch(/not available/u);
    overlay.dispose();
  });

  it("shows how many files the index update could not index", async () => {
    const { overlay } = makeOverlay("worker", {
      files: 5,
      updated: 0,
      removed: 0,
      failed: 2,
      stopped: false,
    });
    // The summary and the search results arrive through promises.
    await new Promise((resolve) => setImmediate(resolve));
    const text = overlay.render(100).join("\n");
    expect(text).toMatch(/Find in all sessions/u);
    expect(text).toMatch(/2 file\(s\) could not be indexed/u);
    overlay.dispose();
  });

  it("puts the cursor after the query from the command line", () => {
    const { overlay } = makeOverlay("zeb");
    overlay.handleInput("r");
    overlay.handleInput("a");
    expect(overlay.render(80).some((line) => line.includes("> zebra"))).toBeTruthy();
  });

  it("closes with Escape and returns nothing", () => {
    const { overlay, result } = makeOverlay("");
    overlay.handleInput(KEYS.escape);
    expect(result()).toBeUndefined();
  });
});

interface SearchCall {
  queryText: string;
  roleFilter: RoleFilter;
  excludeSessionFile: string | undefined;
  resolve: (reply: IndexSearchReply | undefined) => void;
  reject: (error: Error) => void;
}

/**
 * An index whose searches and update the test settles by hand. Unlike the
 * real searcher, it never resolves superseded searches to undefined, so the
 * picker's own checks are what drop stale replies.
 */
function controlledIndex(options: { running?: boolean } = {}) {
  const searches: SearchCall[] = [];
  const listeners = new Set<(progress: SyncProgress) => void>();
  let finishUpdate: ((summary: SyncSummary) => void) | undefined;
  let updateCalls = 0;
  let running = options.running ?? false;
  const updatePromise = new Promise<SyncSummary>((resolve) => {
    finishUpdate = (summary) => {
      running = false;
      resolve(summary);
    };
  });
  const index = {
    searcher: {
      search: (
        queryText: string,
        roleFilter: RoleFilter,
        _limit: number,
        _perSessionLimit?: number,
        _now?: number,
        excludeSessionFile?: string,
      ) =>
        new Promise<IndexSearchReply | undefined>((resolve, reject) => {
          searches.push({ queryText, roleFilter, excludeSessionFile, resolve, reject });
        }),
    },
    updater: {
      get isRunning() {
        return running;
      },
      progress: undefined,
      onProgress: (listener: (progress: SyncProgress) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      update: () => {
        updateCalls += 1;
        running = true;
        return updatePromise;
      },
    },
  };
  return {
    index,
    searches,
    listeners,
    finishUpdate: (summary: SyncSummary) => finishUpdate?.(summary),
    updateCalls: () => updateCalls,
  };
}

function indexHit(entryId: string, text: string): SearchHit {
  return {
    sessionFile: "/tmp/other.jsonl",
    sessionId: "other",
    cwd: "/work/other",
    entryId,
    part: 0,
    kind: "user",
    timestamp: 1,
    onActiveBranch: true,
    text,
    clippedStart: false,
    clippedEnd: false,
    fuzzy: false,
  };
}

/** Types at the end of the input; the input opens with its cursor at the start. */
function typeText(overlay: FinderOverlay, text: string): void {
  overlay.handleInput(KEYS.lineEnd);
  for (const character of text) {
    overlay.handleInput(character);
  }
}

function clearInput(overlay: FinderOverlay, length: number): void {
  overlay.handleInput(KEYS.lineEnd);
  for (let count = 0; count < length; count += 1) {
    overlay.handleInput(KEYS.backspace);
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

const EMPTY_SUMMARY: SyncSummary = {
  files: 0,
  updated: 0,
  removed: 0,
  failed: 0,
  stopped: false,
};

describe("FinderOverlay never opens outdated results", () => {
  it("runs the pending current-session search before Enter opens a row", () => {
    const { overlay, result } = makeOverlay("worker");
    overlay.handleInput(KEYS.down);
    // Typing schedules a debounced search; Enter comes before it runs.
    clearInput(overlay, "worker".length);
    typeText(overlay, "picker");
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("u2");
    expect(overlay.queryText).toBe("picker");
  });

  it("waits for the all-sessions search of the new input before Enter opens a row", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "old",
      scope: "all",
      index: control.index,
    });
    control.searches[0]?.resolve({
      hits: [indexHit("e-old", "old text")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();

    typeText(overlay, "er");
    overlay.handleInput(KEYS.enter);
    expect(result(), 'Enter must not open a row of the results for "old"').toBe("open");
    expect(control.searches.at(-1)?.queryText, "Enter runs the pending search at once").toBe(
      "older",
    );
    expect(overlay.render(120).join("\n")).toMatch(/press Enter again/u);

    control.searches.at(-1)?.resolve({
      hits: [indexHit("e-older", "older text")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("e-older");
    expect(overlay.queryText).toBe("older");
  });

  it("ignores Enter after a role filter change until its results arrive", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "x",
      scope: "all",
      index: control.index,
    });
    control.searches[0]?.resolve({
      hits: [indexHit("e-all", "x")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    overlay.handleInput(KEYS.tab);
    overlay.handleInput(KEYS.enter);
    expect(result()).toBe("open");
    expect(control.searches, "Enter does not start a duplicate search").toHaveLength(2);
    overlay.dispose();
  });

  it("drops replies and errors of superseded index searches", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "first",
      scope: "all",
      index: control.index,
    });
    overlay.handleInput(KEYS.tab);
    expect(control.searches).toHaveLength(2);
    // The newer search answers first, then the older one replies and fails late.
    control.searches[1]?.resolve({
      hits: [indexHit("e-new", "first new")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    control.searches[0]?.resolve({
      hits: [indexHit("e-stale", "first stale")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    let text = overlay.render(120).join("\n");
    expect(text).toMatch(/first new/u);
    expect(text).not.toMatch(/first stale/u);

    overlay.handleInput(KEYS.tab);
    control.searches[2]?.resolve({
      hits: [indexHit("e-newest", "first newest")],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    control.searches[1]?.reject(new Error("late failure"));
    await settle();
    text = overlay.render(120).join("\n");
    expect(text).not.toMatch(/late failure/u);
    expect(text).toMatch(/first newest/u);

    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("e-newest");
  });

  it("shows the error of the newest index search", async () => {
    const control = controlledIndex();
    const { overlay } = makeOverlayWith({ initialQuery: "x", scope: "all", index: control.index });
    control.searches[0]?.reject(new Error("disk gone"));
    await settle();
    expect(overlay.render(120).join("\n")).toMatch(/Index search failed: disk gone/u);
    overlay.dispose();
  });
});

describe("FinderOverlay joins a running index update", () => {
  it("follows the startup update when Ctrl-S first enters all sessions", async () => {
    const control = controlledIndex({ running: true });
    const { overlay } = makeOverlayWith({
      initialQuery: "worker",
      scope: "current",
      index: control.index,
    });
    expect(control.updateCalls()).toBe(0);

    overlay.handleInput(KEYS.ctrlS);
    expect(control.updateCalls(), "joins the running update").toBe(1);
    expect(control.listeners.size, "listens to its progress").toBe(1);

    for (const listener of control.listeners) {
      listener({ done: 3, total: 10, changed: false });
    }
    expect(overlay.render(120).join("\n")).toMatch(/indexing 3\/10/u);

    const searchesBefore = control.searches.length;
    control.finishUpdate({ ...EMPTY_SUMMARY, files: 10, updated: 4 });
    await settle();
    expect(control.searches.length, "results refresh when the update ends").toBeGreaterThan(
      searchesBefore,
    );
    expect(overlay.render(120).join("\n")).not.toMatch(/indexing/u);

    overlay.dispose();
  });

  it("does not join twice while toggling scopes during one update", () => {
    const control = controlledIndex({ running: true });
    const { overlay } = makeOverlayWith({
      initialQuery: "",
      scope: "current",
      index: control.index,
    });
    overlay.handleInput(KEYS.ctrlS);
    overlay.handleInput(KEYS.ctrlS);
    overlay.handleInput(KEYS.ctrlS);
    expect(control.updateCalls()).toBe(1);
    expect(control.listeners.size).toBe(1);
    overlay.dispose();
  });
});

describe("FinderOverlay makes filters and caps visible", () => {
  it("says that cwd: only applies to all sessions in /find", () => {
    const { overlay } = makeOverlay("worker cwd:project");
    expect(overlay.render(120).join("\n")).toMatch(/cwd: applies only to all sessions/u);
    overlay.dispose();
  });

  it("does not show the cwd note in all sessions", async () => {
    const { overlay } = makeOverlay("worker cwd:project", EMPTY_SUMMARY);
    await settle();
    expect(overlay.render(120).join("\n")).not.toMatch(/applies only to all sessions/u);
    overlay.dispose();
  });

  it("explains an invalid since: or until: value and ignores the filter in /find", () => {
    const { overlay } = makeOverlay("worker since:yesterday until:2026-13-01");
    const screen = overlay.render(160).join("\n");
    expect(screen).toMatch(/since: needs a duration like 2d or a date like 2026-11-01/u);
    expect(screen).toMatch(/until: needs a duration like 2d or a date like 2026-11-01/u);
    expect(screen, "the invalid filters do not hide matches").toMatch(/\b3 matches\b/u);
    overlay.dispose();
  });

  it("explains an invalid since: value in all sessions too", async () => {
    const { overlay } = makeOverlay("worker since:2x", EMPTY_SUMMARY);
    await settle();
    expect(overlay.render(160).join("\n")).toMatch(/since: needs a duration like 2d/u);
    overlay.dispose();
  });

  it("shows no note for valid time filters", () => {
    const { overlay } = makeOverlay("worker since:2d until:2026-11-01");
    expect(overlay.render(160).join("\n")).not.toMatch(/needs a duration/u);
    overlay.dispose();
  });

  it("shows how many current-session results are listed when the list is capped", () => {
    const entries = Array.from({ length: 520 }, (_, index) =>
      userEntry(`u${index}`, index === 0 ? null : `u${index - 1}`, `note ${index}`),
    );
    const { overlay } = makeOverlayWith({
      initialQuery: "note",
      scope: "current",
      index: undefined,
      entries,
    });
    expect(overlay.render(120).join("\n")).toMatch(/showing 500 of 520 matches/u);
    overlay.dispose();
  });

  it("formats match counts", () => {
    expect(matchCountText(1, 1, false)).toBe("1 match");
    expect(matchCountText(3, 3, false)).toBe("3 matches");
    expect(matchCountText(200, 200, true)).toBe("200+ matches");
    expect(matchCountText(500, 812, false)).toBe("showing 500 of 812 matches");
    expect(matchCountText(86, 86, false, 7)).toBe("86 matches in 7 sessions");
    expect(matchCountText(1, 1, false, 1)).toBe("1 match in 1 session");
    expect(matchCountText(200, 200, true, 12)).toBe("200+ matches in 12 sessions");
  });
});

/** A hit of session `session`, `minutesAgo` before now. */
function sessionHit(session: string, entryId: string, minutesAgo: number): SearchHit {
  return {
    ...indexHit(entryId, `text of ${entryId}`),
    sessionFile: `/tmp/${session}.jsonl`,
    sessionId: session,
    cwd: `/home/me/work/${session}`,
    timestamp: Date.now() - minutesAgo * 60_000,
  };
}

/** Gives a fixture entry a timestamp `minutesAgo` before now. */
function entryAt(entry: Record<string, unknown>, minutesAgo: number): Record<string, unknown> {
  return { ...entry, timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString() };
}

/** The visible list row with the selection marker. */
function selectedLine(overlay: FinderOverlay): string {
  const line = overlay.render(100).find((each) => each.includes("▸"));
  if (line === undefined) expect.fail("a row is selected");
  return line;
}

/** Opens all sessions and lists `hits` as the reply to the first search. */
async function groupedOverlay(
  hits: SearchHit[],
  sessionsWithMore: string[] = [],
  entries?: unknown[],
): Promise<{
  overlay: FinderOverlay;
  result: () => SearchHit | undefined | "open";
  control: ReturnType<typeof controlledIndex>;
}> {
  const control = controlledIndex();
  const opened = makeOverlayWith({
    initialQuery: "text",
    scope: "all",
    index: control.index,
    ...(entries === undefined ? {} : { entries }),
  });
  control.searches[0]?.resolve({ hits, truncated: false, sessionsWithMore });
  await settle();
  // The first render sizes the list, as it does in pi before any key arrives.
  opened.overlay.render(100);
  return { ...opened, control };
}

/** Five sessions of four hits each, newest session first: 25 rows with headers. */
function fiveSessions(): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const [position, session] of ["a", "b", "c", "d", "e"].entries()) {
    for (let number = 0; number < 4; number += 1) {
      hits.push(sessionHit(session, `${session}${number}`, position * 10 + number));
    }
  }
  return hits;
}

describe("groupHitsBySession", () => {
  it("orders groups by their newest hit and keeps hit order inside a group", () => {
    const hits = [
      sessionHit("a", "a0", 5),
      sessionHit("b", "b0", 1),
      sessionHit("a", "a1", 9),
      sessionHit("b", "b1", 2),
    ];
    const grouped = groupHitsBySession(hits, ["/tmp/a.jsonl"]);
    expect(grouped.hits.map((hit) => hit.entryId)).toStrictEqual(["b0", "b1", "a0", "a1"]);
    expect(grouped.groups.map((group) => [group.key, group.hitCount, group.capped])).toStrictEqual([
      ["/tmp/b.jsonl", 2, false],
      ["/tmp/a.jsonl", 2, true],
    ]);
  });
});

describe("FinderOverlay groups all-sessions results by session", () => {
  it("shows one header per session within the width, without repeating the label on hits", async () => {
    const hits = [sessionHit("a", "a0", 3), sessionHit("a", "a1", 4)];
    const { overlay } = await groupedOverlay(
      hits,
      ["/tmp/a.jsonl"],
      [entryAt(userEntry("s0", null, "text of s0"), 60)],
    );
    for (const width of [40, 60, 100, 160]) {
      for (const line of overlay.render(width)) {
        expect(
          visibleWidth(line),
          `line wider than ${width}: ${JSON.stringify(line)}`,
        ).toBeLessThanOrEqual(width);
      }
    }
    const lines = overlay.render(100);
    const text = lines.join("\n");
    expect(text).toMatch(/3 matches in 2 sessions/u);
    expect(text).toMatch(/~\/work\/a · 2\+ matches · 3m/u);
    expect(text).toMatch(/│ \/work · this session · 1 match · 1h/u);
    const hitLines = lines.filter((line) => /user\s+text of/u.test(line));
    expect(hitLines).toHaveLength(3);
    for (const line of hitLines) {
      expect(line, "hit rows leave the session to the header").not.toMatch(/~\/work/u);
    }
    overlay.dispose();
  });

  it("never selects a header with Up and Down", async () => {
    const { overlay, result } = await groupedOverlay([
      sessionHit("a", "a0", 1),
      sessionHit("b", "b0", 2),
      sessionHit("b", "b1", 3),
      sessionHit("c", "c0", 4),
    ]);
    const visited: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      const line = selectedLine(overlay);
      expect(line, "the selected row is not a header").not.toMatch(/match/u);
      visited.push(/text of (\w+)/u.exec(line)?.[1] ?? "?");
      overlay.handleInput(KEYS.down);
    }
    expect(visited).toStrictEqual(["a0", "b0", "b1", "c0", "c0", "c0"]);
    overlay.handleInput(KEYS.up);
    overlay.handleInput(KEYS.up);
    overlay.handleInput(KEYS.up);
    overlay.handleInput(KEYS.up);
    expect(selectedLine(overlay), "Up stops at the first hit, not its header").toMatch(
      /text of a0/u,
    );
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("a0");
  });

  it("pages by rows across groups, skipping headers and keeping the header in view", async () => {
    const { overlay } = await groupedOverlay(fiveSessions());
    // A 30-row terminal gives a list of 7 rows. Rows: 0 header a, 1-4 a0-a3, 5 header b, 6-9 b0-b3, ...
    overlay.handleInput(KEYS.pageDown);
    expect(selectedLine(overlay)).toMatch(/text of b2/u);
    // Row 8 + 7 = 15 is the header of d, so the page lands on d's first hit.
    overlay.handleInput(KEYS.pageDown);
    expect(selectedLine(overlay)).toMatch(/text of d0/u);
    expect(overlay.render(100).join("\n")).toMatch(/~\/work\/d · 4 matches/u);
    overlay.handleInput(KEYS.pageDown);
    overlay.handleInput(KEYS.pageDown);
    expect(selectedLine(overlay), "paging stops at the last hit").toMatch(/text of e3/u);
    overlay.handleInput(KEYS.pageUp);
    expect(selectedLine(overlay)).toMatch(/text of d1/u);
    // Row 17 - 7 = 10 is the header of c, so the page lands on c's first hit.
    overlay.handleInput(KEYS.pageUp);
    expect(selectedLine(overlay)).toMatch(/text of c0/u);
    overlay.handleInput(KEYS.pageUp);
    expect(selectedLine(overlay)).toMatch(/text of a3/u);
    overlay.handleInput(KEYS.pageUp);
    expect(selectedLine(overlay), "paging up stops at the first hit").toMatch(/text of a0/u);
    expect(overlay.render(100).join("\n")).toMatch(/~\/work\/a · 4 matches/u);
    overlay.dispose();
  });

  it("scrolls the header of the selected group back into view when moving up", async () => {
    const { overlay } = await groupedOverlay(fiveSessions());
    for (let step = 0; step < 16; step += 1) {
      overlay.handleInput(KEYS.down);
    }
    expect(selectedLine(overlay)).toMatch(/text of e0/u);
    expect(overlay.render(100).join("\n")).not.toMatch(/~\/work\/c · /u);
    // Up from d0 reaches c3, four rows below the header of c, so the header fits and shows.
    for (let step = 0; step < 5; step += 1) {
      overlay.handleInput(KEYS.up);
    }
    expect(selectedLine(overlay)).toMatch(/text of c3/u);
    expect(overlay.render(100).join("\n")).toMatch(/~\/work\/c · 4 matches/u);
    overlay.dispose();
  });

  it("keeps the selected hit when a refresh reorders the groups", async () => {
    const { overlay, result, control } = await groupedOverlay([
      sessionHit("a", "a0", 1),
      sessionHit("b", "b0", 2),
      sessionHit("b", "b1", 3),
    ]);
    overlay.handleInput(KEYS.down);
    overlay.handleInput(KEYS.down);
    expect(selectedLine(overlay)).toMatch(/text of b1/u);

    for (const listener of control.listeners) {
      listener({ done: 1, total: 2, changed: true });
    }
    await settle();
    expect(control.searches, "new index data refreshes the results").toHaveLength(2);
    control.searches[1]?.resolve({
      hits: [
        sessionHit("n", "n0", 0),
        sessionHit("a", "a0", 1),
        sessionHit("b", "b0", 2),
        sessionHit("b", "b1", 3),
      ],
      truncated: false,
      sessionsWithMore: [],
    });
    await settle();
    expect(selectedLine(overlay)).toMatch(/text of b1/u);
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("b1");
  });

  it("keeps /find a flat list without session headers", () => {
    const { overlay } = makeOverlay("worker");
    const lines = overlay.render(100);
    const text = lines.join("\n");
    expect(text).toMatch(/3 matches/u);
    expect(text).not.toMatch(/in \d+ session/u);
    expect(text, "no session header").not.toMatch(/\/work · /u);
    overlay.handleInput(KEYS.down);
    expect(selectedLine(overlay), "Down moves to the second hit, not past a header").toMatch(
      /assistant/u,
    );
    overlay.dispose();
  });
});

describe("FinderOverlay copies and inserts matches", () => {
  const CTRL_X = "\u0018";
  /** Alt-Enter as a terminal without the Kitty keyboard protocol sends it. */
  const ALT_ENTER = "\u001b\r";
  const longText = `${"a".repeat(5000)} needle ${"b".repeat(5000)}`;

  it("copies the full text of the selected match and stays open", async () => {
    const copied: string[] = [];
    const { overlay, closedWith } = makeOverlayWith({
      initialQuery: "needle",
      scope: "current",
      index: undefined,
      entries: [userEntry("long", null, longText)],
      copyToClipboard: (text) => {
        copied.push(text);
        return Promise.resolve();
      },
    });
    overlay.handleInput(CTRL_X);
    await settle();
    expect(copied, "the whole message, not the preview window").toStrictEqual([longText]);
    expect(closedWith()).toBe("open");
    expect(overlay.render(120).join("\n")).toMatch(/Copied 10,008 characters/u);
    overlay.handleInput(KEYS.down);
    expect(overlay.render(120).join("\n"), "the note goes on the next key").not.toMatch(/Copied/u);
    overlay.dispose();
  });

  it("strips terminal escapes and control characters before copying", async () => {
    const copied: string[] = [];
    const { overlay } = makeOverlayWith({
      initialQuery: "red",
      scope: "current",
      index: undefined,
      entries: [
        userEntry(
          "c1",
          null,
          "\u001b[31mred\u001b[0m\tcell\r\nnext\u0007 line\u001b]0;title\u0007",
        ),
      ],
      copyToClipboard: (text) => {
        copied.push(text);
        return Promise.resolve();
      },
    });
    overlay.handleInput(CTRL_X);
    await settle();
    expect(copied).toStrictEqual(["red\tcell\nnext line"]);
    overlay.dispose();
  });

  it("shows an error when copying fails", async () => {
    const { overlay, closedWith } = makeOverlayWith({
      initialQuery: "worker",
      scope: "current",
      index: undefined,
      copyToClipboard: () => Promise.reject(new Error("no clipboard tool found")),
    });
    overlay.handleInput(CTRL_X);
    await settle();
    expect(closedWith()).toBe("open");
    expect(overlay.render(120).join("\n")).toMatch(/Copy failed: no clipboard tool found/u);
    overlay.dispose();
  });

  it("closes with the insert action on Alt-Enter", () => {
    const { overlay, closedWith } = makeOverlay("worker");
    overlay.handleInput(KEYS.down);
    overlay.handleInput(ALT_ENTER);
    const closed = closedWith();
    if (closed === "open" || closed === undefined) expect.fail("Expected a search result");
    expect(closed.action).toBe("insert");
    expect(closed.hit.entryId).toBe("a1");
  });

  it("closes with the open action on Enter", () => {
    const { overlay, closedWith } = makeOverlay("worker");
    overlay.handleInput(KEYS.enter);
    const closed = closedWith();
    if (closed === "open" || closed === undefined) expect.fail("Expected a search result");
    expect(closed.action).toBe("open");
  });
});

/** Opens all sessions on `query` and answers the first index search with `hits`. */
async function mergedOverlay(setup: {
  query: string;
  entries: unknown[];
  indexHits: SearchHit[];
  sessionsWithMore?: string[];
  truncated?: boolean;
  sessionFile?: string | null;
  cwd?: string;
}) {
  const control = controlledIndex();
  const opened = makeOverlayWith({
    initialQuery: setup.query,
    scope: "all",
    index: control.index,
    entries: setup.entries,
    ...(setup.sessionFile === undefined ? {} : { sessionFile: setup.sessionFile }),
    ...(setup.cwd === undefined ? {} : { cwd: setup.cwd }),
  });
  control.searches[0]?.resolve({
    hits: setup.indexHits,
    truncated: setup.truncated ?? false,
    sessionsWithMore: setup.sessionsWithMore ?? [],
  });
  await settle();
  return { ...opened, control, text: () => opened.overlay.render(120).join("\n") };
}

describe("FinderOverlay lists the open session from memory in all sessions", () => {
  it("shows a current-session message that the index does not have yet", async () => {
    const { overlay, text, result } = await mergedOverlay({
      query: "deploy",
      entries: [entryAt(userEntry("fresh", null, "deploy the fresh build"), 0)],
      indexHits: [{ ...sessionHit("a", "a0", 5), text: "deploy old" }],
    });
    const shown = text();
    expect(shown).toMatch(/2 matches in 2 sessions/u);
    expect(shown).toMatch(/\/work · this session · 1 match/u);
    expect(shown).toMatch(/deploy the fresh build/u);
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId, "the newest hit, from the open session, comes first").toBe("fresh");
  });

  it("replaces the index's hits of the open session instead of listing them twice", async () => {
    const { overlay, text } = await mergedOverlay({
      query: "deploy",
      entries: [
        entryAt(userEntry("u1", null, "deploy now"), 30),
        entryAt(userEntry("u2", "u1", "deploy again"), 1),
      ],
      indexHits: [
        { ...sessionHit("a", "a0", 10), text: "deploy elsewhere" },
        { ...sessionHit("s", "u1", 30), sessionFile: "/tmp/s.jsonl", text: "deploy stale copy" },
      ],
      sessionsWithMore: ["/tmp/s.jsonl"],
    });
    const shown = text();
    expect(shown).toMatch(/3 matches in 2 sessions/u);
    expect(shown, "not capped by the index's stale cap").toMatch(/this session · 2 matches/u);
    expect(shown).not.toMatch(/stale copy/u);
    const lines = overlay.render(120);
    const order = lines.flatMap((line) => /user\s+deploy (\w+)/u.exec(line)?.[1] ?? []);
    expect(order, "groups stay newest first").toStrictEqual(["again", "now", "elsewhere"]);
    overlay.dispose();
  });

  it("caps the open session at the per-session limit and marks that it has more", async () => {
    const entries = Array.from({ length: 25 }, (_, index) =>
      entryAt(userEntry(`n${index}`, null, `note ${index}`), 25 - index),
    );
    const { overlay, text } = await mergedOverlay({
      query: "note",
      entries,
      indexHits: [{ ...sessionHit("a", "a0", 60), text: "note elsewhere" }],
      truncated: true,
    });
    const shown = text();
    expect(shown).toMatch(/21\+ matches in 2 sessions/u);
    expect(shown).toMatch(/this session · 20\+ matches/u);
    overlay.dispose();
  });

  it("leaves out the open session when cwd: does not match its folder", async () => {
    const entries = [entryAt(userEntry("u1", null, "deploy here"), 0)];
    const indexHits = [{ ...sessionHit("other", "o0", 5), text: "deploy there" }];
    const excluded = await mergedOverlay({ query: "deploy cwd:other", entries, indexHits });
    expect(excluded.text()).not.toMatch(/deploy here/u);
    expect(excluded.text()).toMatch(/1 match in 1 session/u);
    excluded.overlay.dispose();

    const included = await mergedOverlay({
      query: "deploy cwd:project",
      entries,
      indexHits: [],
      cwd: "/work/project",
    });
    expect(included.text()).toMatch(/deploy here/u);
    included.overlay.dispose();
  });

  it("applies the role filter to the open session", async () => {
    const { overlay, text, control } = await mergedOverlay({
      query: "deploy",
      entries: [
        entryAt(userEntry("u1", null, "please deploy"), 2),
        entryAt(assistantEntry("a1", "u1", "deploy done"), 1),
      ],
      indexHits: [],
    });
    expect(text()).toMatch(/2 matches in 1 session/u);
    overlay.handleInput(KEYS.tab);
    expect(control.searches.at(-1)?.roleFilter).toBe("user");
    control.searches.at(-1)?.resolve({ hits: [], truncated: false, sessionsWithMore: [] });
    await settle();
    const shown = text();
    expect(shown).toMatch(/1 match in 1 session/u);
    expect(shown).toMatch(/please deploy/u);
    expect(shown).not.toMatch(/deploy done/u);
    overlay.dispose();
  });

  it("lists an open session that has no file yet", async () => {
    const { overlay, text, result } = await mergedOverlay({
      query: "deploy",
      sessionFile: null,
      entries: [entryAt(userEntry("u1", null, "deploy unsaved"), 0)],
      indexHits: [
        { ...sessionHit("a", "a0", 5), text: "deploy saved" },
        // An indexed copy with the open session's id is the same session.
        { ...sessionHit("s", "u0", 6), text: "deploy same id elsewhere" },
      ],
    });
    const shown = text();
    expect(shown).toMatch(/2 matches in 2 sessions/u);
    expect(shown).toMatch(/\/work · this session · 1 match/u);
    expect(shown).not.toMatch(/same id elsewhere/u);
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("u1");
    expect(hit.sessionFile).toBeUndefined();
  });

  it("asks the index to leave out the open session's file", async () => {
    const saved = await mergedOverlay({ query: "deploy", entries: [], indexHits: [] });
    expect(saved.control.searches[0]?.excludeSessionFile).toBe("/tmp/s.jsonl");
    saved.overlay.dispose();

    // An unsaved session has no file; its indexed copies are dropped by session id.
    const unsaved = await mergedOverlay({
      query: "deploy",
      entries: [],
      indexHits: [],
      sessionFile: null,
    });
    expect(unsaved.control.searches[0]?.excludeSessionFile).toBeUndefined();
    unsaved.overlay.dispose();
  });

  it("drops a late index reply even though the open session could answer it", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "deploy",
      scope: "all",
      index: control.index,
      entries: [
        entryAt(userEntry("u1", null, "deploy first"), 2),
        entryAt(userEntry("u2", "u1", "deploy second"), 1),
      ],
    });
    typeText(overlay, " first");
    overlay.handleInput(KEYS.enter);
    expect(result(), "Enter waits for the search of the new input").toBe("open");
    control.searches[0]?.resolve({ hits: [], truncated: false, sessionsWithMore: [] });
    await settle();
    expect(overlay.render(120).join("\n")).not.toMatch(/deploy second/u);
    overlay.handleInput(KEYS.enter);
    expect(result(), "the stale reply did not make the results current").toBe("open");

    control.searches.at(-1)?.resolve({ hits: [], truncated: false, sessionsWithMore: [] });
    await settle();
    overlay.handleInput(KEYS.enter);
    const hit = result();
    if (hit === "open" || hit === undefined) expect.fail("Expected a search result");
    expect(hit.entryId).toBe("u1");
  });
});
