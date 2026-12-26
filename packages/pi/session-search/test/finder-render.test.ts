import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CurrentSessionSearcher } from "../src/current-session-search.ts";
import { FinderOverlay, type FinderScope } from "../src/finder-overlay.ts";
import type { SearchHit } from "../src/hits.ts";
import type { SyncProgress } from "../src/session-index.ts";
import {
  assistantEntry,
  atTime,
  countingTheme,
  fakeTui,
  shellEntry,
  toolResultEntry,
  userEntry,
} from "./fixtures.ts";

// The preview title shows a local time. Pin the zone so snapshots match on every machine.
vi.stubEnv("TZ", "UTC");
afterAll(() => {
  vi.unstubAllEnvs();
});

/** The picker's clock. Ages in the list are relative to it. */
const NOW = Date.parse("2026-03-01T12:00:00.000Z");
const MINUTE = 60_000;

const KEYS = {
  down: "\u001b[B",
  up: "\u001b[A",
  pageDown: "\u001b[6~",
  tab: "\t",
  ctrlD: "\u0004",
  ctrlS: "\u0013",
};

/**
 * A session of 40 messages about an index, newest last, with ages from
 * minutes to months. Two messages are on an abandoned branch.
 */
function sampleEntries(): { entries: Record<string, unknown>[]; offBranch: Set<string> } {
  const entries: Record<string, unknown>[] = [];
  const ages = [400 * 24 * 60, 90 * 24 * 60, 5 * 24 * 60, 30 * 60, 3 * 60, 45, 2, 0];
  let parent: string | null = null;
  for (let number = 0; number < 40; number += 1) {
    const minutesAgo = (ages[Math.floor((number * ages.length) / 40)] as number) + (40 - number);
    const id = `m${number}`;
    let entry: Record<string, unknown>;
    switch (number % 5) {
      case 0:
        entry = userEntry(
          id,
          parent,
          `Question ${number}: how does the index handle file ${number}?`,
        );
        break;
      case 1:
        entry = assistantEntry(
          id,
          parent,
          `Answer ${number}. ${"The index keeps one row per message part and updates it in place. ".repeat(4)}\n\nSecond paragraph:\n- the index worker\n- the index client\n${"Wrapped line about the index. ".repeat(8)}`,
          [{ name: "bash", arguments: { command: `grep -rn index src/file${number}.ts` } }],
        );
        break;
      case 2:
        entry = toolResultEntry(
          id,
          parent,
          "bash",
          `src/file${number}.ts:12: import { index } from "./index.ts";`,
        );
        break;
      case 3:
        entry = shellEntry(id, parent, `cat index-${number}.log`, `index rebuilt in ${number} ms`);
        break;
      default:
        entry = userEntry(
          id,
          parent,
          `Rename the index 🗂️ table ${number}\twith tabs and 日本語 text`,
        );
    }
    entries.push(atTime(entry, NOW - minutesAgo * MINUTE));
    parent = id;
  }
  return { entries, offBranch: new Set(["m7", "m8"]) };
}

/** Index hits of three other sessions for the grouped /find-all list. */
function otherSessionHits(): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const [position, session] of ["alpha", "beta", "gamma"].entries()) {
    for (let number = 0; number < 4; number += 1) {
      hits.push({
        sessionFile: `/tmp/${session}.jsonl`,
        sessionId: session,
        ...(session === "beta" ? { sessionName: "Beta work" } : {}),
        cwd: `/home/me/work/${session}`,
        entryId: `${session}${number}`,
        part: 0,
        kind: number % 2 === 0 ? "user" : "assistant",
        timestamp: NOW - (position * 600 + number * 7) * MINUTE,
        onActiveBranch: number !== 3,
        text: `${session} ${number}: the index of ${session} was rebuilt`,
        clippedStart: false,
        clippedEnd: number === 1,
        fuzzy: false,
      });
    }
  }
  return hits;
}

interface OpenFinderSetup {
  query: string;
  scope?: FinderScope;
  theme?: Theme;
  rows?: number;
  /** Index hits that every all-sessions search answers with. */
  indexHits?: SearchHit[];
}

/** Opens the picker on the sample session with a fake TUI, the way /find and /find-all do. */
function openFinder(setup: OpenFinderSetup) {
  const { entries, offBranch } = sampleEntries();
  const current = new CurrentSessionSearcher({
    sessionFile: "/tmp/open.jsonl",
    sessionId: "open",
    cwd: "/home/me/work/open",
    entries,
    activeEntryIds: new Set(
      entries.map((entry) => entry.id as string).filter((id) => !offBranch.has(id)),
    ),
  });
  const fake = fakeTui(setup.rows ?? 30);
  const indexHits = setup.indexHits ?? otherSessionHits();
  const progressListeners = new Set<(progress: SyncProgress) => void>();
  const index = {
    searcher: {
      search: () => Promise.resolve({ hits: indexHits, truncated: false, sessionsWithMore: [] }),
    },
    updater: {
      isRunning: false,
      progress: undefined,
      onProgress: (listener: (progress: SyncProgress) => void) => {
        progressListeners.add(listener);
        return () => progressListeners.delete(listener);
      },
      update: () => new Promise(() => {}),
    },
  };
  const overlay = new FinderOverlay({
    tui: fake.tui,
    theme: setup.theme ?? countingTheme().theme,
    keybindings: { matches: () => false } as never,
    done: () => {},
    readMatchText: () => Promise.resolve(""),
    copyToClipboard: () => Promise.resolve(),
    scope: setup.scope ?? "current",
    initialQuery: setup.query,
    current,
    index: index as never,
    homeDirectory: "/home/me",
  });
  overlay.focused = true;
  return {
    overlay,
    renderRequests: fake.renderRequests,
    /** Sends an index update's progress to the picker. */
    progress: (progress: SyncProgress) => {
      for (const listener of progressListeners) {
        listener(progress);
      }
    },
  };
}

/** Lets the fake index answer. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The picker's lines after `keys`, rendering after each key as Pi does. */
async function renderAfter(
  setup: OpenFinderSetup,
  keys: readonly string[],
  width = 100,
): Promise<string[]> {
  const { overlay } = openFinder(setup);
  await settle();
  let lines = overlay.render(width);
  for (const key of keys) {
    overlay.handleInput(key);
    await settle();
    lines = overlay.render(width);
  }
  overlay.dispose();
  for (const line of lines) {
    expect(
      visibleWidth(line),
      `line wider than ${width}: ${JSON.stringify(line)}`,
    ).toBeLessThanOrEqual(width);
  }
  // The preview title shows the hit's time in the machine's locale. Replace it with a fixed marker.
  const timestamps = [
    ...sampleEntries().entries.map((entry) => Date.parse(entry.timestamp as string)),
    ...otherSessionHits().map((hit) => hit.timestamp),
  ];
  const localTimes = new Set(timestamps.map((time) => new Date(time).toLocaleString()));
  return lines.map((line) => {
    let normalized = line;
    for (const time of localTimes) {
      normalized = normalized.replace(time, "<local time>");
    }
    return normalized;
  });
}

const STATES: Array<[name: string, setup: OpenFinderSetup, keys: string[], width?: number]> = [
  ["/find on open", { query: "index" }, []],
  ["/find moved down", { query: "index" }, [KEYS.down, KEYS.down, KEYS.down]],
  ["/find paged down", { query: "index" }, [KEYS.pageDown, KEYS.down]],
  ["/find moved back up", { query: "index" }, [KEYS.pageDown, KEYS.up, KEYS.up]],
  ["/find preview scrolled", { query: "index" }, [KEYS.down, KEYS.ctrlD]],
  ["/find user role", { query: "index" }, [KEYS.tab]],
  ["/find narrow", { query: "index" }, [KEYS.down], 60],
  ["/find wide and tall", { query: "index", rows: 50 }, [KEYS.down], 160],
  ["/find typed", { query: "inde" }, ["x", " ", "t"]],
  ["/find no matches", { query: "zebra" }, []],
  ["/find-all grouped", { query: "index", scope: "all" }, []],
  ["/find-all moved down", { query: "index", scope: "all" }, [KEYS.down, KEYS.down, KEYS.down]],
  ["/find-all paged", { query: "index", scope: "all" }, [KEYS.pageDown, KEYS.pageDown]],
  ["scope switched to all", { query: "index" }, [KEYS.ctrlS]],
];

describe("finder output", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  for (const [name, setup, keys, width] of STATES) {
    it(`renders ${name}`, async () => {
      expect(await renderAfter(setup, keys, width)).toMatchSnapshot();
    });
  }
});

/** Styling calls made while running `step`. The counting theme counts them. */
function countCalls(counter: ReturnType<typeof countingTheme>, step: () => void): number {
  counter.reset();
  step();
  return counter.calls();
}

/** Styling calls for pressing Down and rendering, in a picker on a terminal of `rows` rows. */
function callsToMoveDown(rows: number): number {
  const counter = countingTheme();
  const { overlay } = openFinder({ query: "index", theme: counter.theme, rows });
  overlay.render(100);
  overlay.handleInput(KEYS.down);
  overlay.render(100);
  const calls = countCalls(counter, () => {
    overlay.handleInput(KEYS.down);
    overlay.render(100);
  });
  overlay.dispose();
  return calls;
}

describe("finder rendering work", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("returns the last frame when nothing changed", () => {
    const counter = countingTheme();
    const { overlay } = openFinder({ query: "index", theme: counter.theme });
    const first = overlay.render(100);
    expect(countCalls(counter, () => expect(overlay.render(100)).toBe(first))).toBe(0);
    overlay.dispose();
  });

  it("formats only the rows a selection move changes, whatever the list height", () => {
    // A 50-row terminal shows twice the list rows of a 30-row one. Formatting every
    // visible row again would cost two to four styling calls per extra row.
    expect(callsToMoveDown(50)).toBe(callsToMoveDown(30));
  });

  it("keeps list rows while typing until the results change", () => {
    const counter = countingTheme();
    const tall = openFinder({ query: "index", theme: counter.theme, rows: 50 });
    tall.overlay.render(100);
    const typingTall = countCalls(counter, () => {
      tall.overlay.handleInput(" ");
      tall.overlay.render(100);
    });
    const short = openFinder({ query: "index", theme: counter.theme, rows: 30 });
    short.overlay.render(100);
    const typingShort = countCalls(counter, () => {
      short.overlay.handleInput(" ");
      short.overlay.render(100);
    });
    expect(typingTall).toBe(typingShort);
    tall.overlay.dispose();
    short.overlay.dispose();
  });

  it("redraws everything after a width or theme change", () => {
    const counter = countingTheme();
    const { overlay } = openFinder({ query: "index", theme: counter.theme });
    const first = countCalls(counter, () => overlay.render(100));
    const narrow = overlay.render(80);
    for (const line of narrow) {
      expect(visibleWidth(line)).toBe(80);
    }
    overlay.render(100);
    overlay.invalidate();
    expect(countCalls(counter, () => overlay.render(100))).toBe(first);
    overlay.dispose();
  });

  it("redraws when focus moves away from the input", () => {
    const { overlay } = openFinder({ query: "index" });
    const focused = overlay.render(100);
    overlay.focused = false;
    expect(overlay.render(100)).not.toStrictEqual(focused);
    overlay.dispose();
  });

  it("updates ages as time passes without other changes", () => {
    const { overlay } = openFinder({ query: "index" });
    // The newest message is a minute old; its age is the last text before the dim style ends.
    const before = overlay.render(100).join("\n");
    expect(before).toContain(" 1m\u001b[39m");
    vi.setSystemTime(NOW + 5 * MINUTE);
    const later = overlay.render(100).join("\n");
    expect(later.includes(" 1m\u001b[39m")).toBeFalsy();
    expect(later).toContain(" 6m\u001b[39m");
    vi.setSystemTime(NOW);
    overlay.dispose();
  });

  it("asks for a render on index progress only when the status line changes", async () => {
    const { overlay, renderRequests, progress } = openFinder({ query: "index", scope: "all" });
    await settle();
    overlay.render(100);
    const before = renderRequests();
    progress({ done: 1, total: 10, changed: false });
    expect(renderRequests()).toBe(before + 1);
    expect(overlay.render(100).join("\n")).toMatch(/indexing 1\/10/u);

    progress({ done: 1, total: 10, changed: false });
    expect(renderRequests(), "the same text needs no render").toBe(before + 1);

    // /find does not show index progress.
    overlay.handleInput(KEYS.ctrlS);
    const inCurrent = renderRequests();
    progress({ done: 2, total: 10, changed: false });
    expect(renderRequests()).toBe(inCurrent);
    overlay.dispose();
  });
});
