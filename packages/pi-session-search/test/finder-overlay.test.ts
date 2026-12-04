import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import { CurrentSessionSearcher } from "../src/current-session-search.ts";
import { FinderOverlay, matchCountText } from "../src/finder-overlay.ts";
import type { SearchHit } from "../src/hits.ts";
import type { IndexSearchReply } from "../src/index-client.ts";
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
  down: "\u001b[B",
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
    searcher: { search: () => Promise.resolve({ hits: [], truncated: false }) },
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
): { overlay: FinderOverlay; result: () => SearchHit | undefined | "open" } {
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
}): { overlay: FinderOverlay; result: () => SearchHit | undefined | "open" } {
  let outcome: SearchHit | undefined | "open" = "open";
  const entries = setup.entries ?? [
    userEntry("u1", null, "Explain the index worker"),
    assistantEntry("a1", "u1", "The index worker runs SQLite off the main thread.", [
      { name: "bash", arguments: { command: "ls worker" } },
    ]),
    userEntry("u2", "a1", "And the picker?"),
  ];
  const overlay = new FinderOverlay({
    tui: { terminal: { rows: 30 }, requestRender() {} } as never,
    theme: plainTheme as never,
    keybindings: { matches: () => false } as never,
    done: (hit) => {
      outcome = hit;
    },
    scope: setup.scope,
    initialQuery: setup.initialQuery,
    current: new CurrentSessionSearcher({
      sessionFile: "/tmp/s.jsonl",
      sessionId: "s",
      cwd: "/work",
      entries,
      activeEntryIds: new Set(entries.map((entry) => (entry as { id: string }).id)),
    }),
    index: setup.index as never,
    currentSessionFile: "/tmp/s.jsonl",
    homeDirectory: "/home/me",
  });
  return { overlay, result: () => outcome };
}

describe("FinderOverlay", () => {
  it("renders every line within the given width", () => {
    const { overlay } = makeOverlay("worker");
    for (const width of [60, 100, 160]) {
      const lines = overlay.render(width);
      assert.ok(lines.length >= 14);
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `line wider than ${width}: ${JSON.stringify(line)}`);
      }
    }
    overlay.dispose();
  });

  it("shows the match count and opens the selected hit with Enter", () => {
    const { overlay, result } = makeOverlay("worker");
    assert.match(overlay.render(100).join("\n"), /3 matches/u);
    overlay.handleInput(KEYS.down);
    overlay.handleInput(KEYS.enter);
    const hit = result();
    assert.ok(hit !== "open" && hit !== undefined);
    assert.equal(hit.entryId, "a1");
    assert.equal(overlay.queryText, "worker");
  });

  it("cycles the role filter with Tab", () => {
    const { overlay } = makeOverlay("worker");
    overlay.handleInput(KEYS.tab);
    const text = overlay.render(100).join("\n");
    assert.match(text, /\[user\]/u);
    assert.match(text, /1 match\b/u);
    overlay.dispose();
  });

  it("stays in the current scope when no index is available", () => {
    const { overlay } = makeOverlay("worker");
    overlay.handleInput(KEYS.ctrlS);
    const text = overlay.render(100).join("\n");
    assert.match(text, /Find in this session/u);
    assert.match(text, /not available/u);
    overlay.dispose();
  });

  it("shows how many files the index update could not index or left to another pi", async () => {
    const { overlay } = makeOverlay("worker", {
      files: 5,
      updated: 0,
      removed: 0,
      busy: 1,
      failed: 2,
      stopped: false,
    });
    // The summary and the search results arrive through promises.
    await new Promise((resolve) => setImmediate(resolve));
    const text = overlay.render(100).join("\n");
    assert.match(text, /Find in all sessions/u);
    assert.match(
      text,
      /2 file\(s\) could not be indexed · 1 file\(s\) being indexed by another pi/u,
    );
    overlay.dispose();
  });

  it("puts the cursor after the query from the command line", () => {
    const { overlay } = makeOverlay("zeb");
    overlay.handleInput("r");
    overlay.handleInput("a");
    assert.ok(overlay.render(80).some((line) => line.includes("› zebra")));
  });

  it("closes with Escape and returns nothing", () => {
    const { overlay, result } = makeOverlay("");
    overlay.handleInput(KEYS.escape);
    assert.equal(result(), undefined);
  });
});

interface SearchCall {
  queryText: string;
  roleFilter: RoleFilter;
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
      search: (queryText: string, roleFilter: RoleFilter) =>
        new Promise<IndexSearchReply | undefined>((resolve, reject) => {
          searches.push({ queryText, roleFilter, resolve, reject });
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
  busy: 0,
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
    assert.ok(hit !== "open" && hit !== undefined);
    assert.equal(hit.entryId, "u2");
    assert.equal(overlay.queryText, "picker");
  });

  it("waits for the all-sessions search of the new input before Enter opens a row", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "old",
      scope: "all",
      index: control.index,
    });
    control.searches[0]?.resolve({ hits: [indexHit("e-old", "old text")], truncated: false });
    await settle();

    typeText(overlay, "er");
    overlay.handleInput(KEYS.enter);
    assert.equal(result(), "open", 'Enter must not open a row of the results for "old"');
    assert.equal(
      control.searches.at(-1)?.queryText,
      "older",
      "Enter runs the pending search at once",
    );
    assert.match(overlay.render(120).join("\n"), /press Enter again/u);

    control.searches
      .at(-1)
      ?.resolve({ hits: [indexHit("e-older", "older text")], truncated: false });
    await settle();
    overlay.handleInput(KEYS.enter);
    const hit = result();
    assert.ok(hit !== "open" && hit !== undefined);
    assert.equal(hit.entryId, "e-older");
    assert.equal(overlay.queryText, "older");
  });

  it("ignores Enter after a role filter change until its results arrive", async () => {
    const control = controlledIndex();
    const { overlay, result } = makeOverlayWith({
      initialQuery: "x",
      scope: "all",
      index: control.index,
    });
    control.searches[0]?.resolve({ hits: [indexHit("e-all", "x")], truncated: false });
    await settle();
    overlay.handleInput(KEYS.tab);
    overlay.handleInput(KEYS.enter);
    assert.equal(result(), "open");
    assert.equal(control.searches.length, 2, "Enter does not start a duplicate search");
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
    assert.equal(control.searches.length, 2);
    // The newer search answers first, then the older one replies and fails late.
    control.searches[1]?.resolve({ hits: [indexHit("e-new", "first new")], truncated: false });
    await settle();
    control.searches[0]?.resolve({ hits: [indexHit("e-stale", "first stale")], truncated: false });
    await settle();
    let text = overlay.render(120).join("\n");
    assert.match(text, /first new/u);
    assert.doesNotMatch(text, /first stale/u);

    overlay.handleInput(KEYS.tab);
    control.searches[2]?.resolve({
      hits: [indexHit("e-newest", "first newest")],
      truncated: false,
    });
    await settle();
    control.searches[1]?.reject(new Error("late failure"));
    await settle();
    text = overlay.render(120).join("\n");
    assert.doesNotMatch(text, /late failure/u);
    assert.match(text, /first newest/u);

    overlay.handleInput(KEYS.enter);
    const hit = result();
    assert.ok(hit !== "open" && hit !== undefined);
    assert.equal(hit.entryId, "e-newest");
  });

  it("shows the error of the newest index search", async () => {
    const control = controlledIndex();
    const { overlay } = makeOverlayWith({ initialQuery: "x", scope: "all", index: control.index });
    control.searches[0]?.reject(new Error("disk gone"));
    await settle();
    assert.match(overlay.render(120).join("\n"), /Index search failed: disk gone/u);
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
    assert.equal(control.updateCalls(), 0);

    overlay.handleInput(KEYS.ctrlS);
    assert.equal(control.updateCalls(), 1, "joins the running update");
    assert.equal(control.listeners.size, 1, "listens to its progress");

    for (const listener of control.listeners) {
      listener({ done: 3, total: 10, changed: false });
    }
    assert.match(overlay.render(120).join("\n"), /indexing 3\/10/u);

    const searchesBefore = control.searches.length;
    control.finishUpdate({ ...EMPTY_SUMMARY, files: 10, updated: 4 });
    await settle();
    assert.ok(control.searches.length > searchesBefore, "results refresh when the update ends");
    assert.doesNotMatch(overlay.render(120).join("\n"), /indexing/u);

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
    assert.equal(control.updateCalls(), 1);
    assert.equal(control.listeners.size, 1);
    overlay.dispose();
  });
});

describe("FinderOverlay makes filters and caps visible", () => {
  it("says that cwd: only applies to all sessions in /find", () => {
    const { overlay } = makeOverlay("worker cwd:project");
    assert.match(overlay.render(120).join("\n"), /cwd: applies only to all sessions/u);
    overlay.dispose();
  });

  it("does not show the cwd note in all sessions", async () => {
    const { overlay } = makeOverlay("worker cwd:project", EMPTY_SUMMARY);
    await settle();
    assert.doesNotMatch(overlay.render(120).join("\n"), /applies only to all sessions/u);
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
    assert.match(overlay.render(120).join("\n"), /showing 500 of 520 matches/u);
    overlay.dispose();
  });

  it("formats match counts", () => {
    assert.equal(matchCountText(1, 1, false), "1 match");
    assert.equal(matchCountText(3, 3, false), "3 matches");
    assert.equal(matchCountText(200, 200, true), "200+ matches");
    assert.equal(matchCountText(500, 812, false), "showing 500 of 812 matches");
  });
});
