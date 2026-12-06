import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { mock } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { CurrentSessionSearcher } from "../src/current-session-search.ts";
import { FinderOverlay, type FinderScope } from "../src/finder-overlay.ts";
import type { SearchHit } from "../src/hits.ts";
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
process.env.TZ = "UTC";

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

export interface OpenFinderSetup {
  query: string;
  scope?: FinderScope;
  theme?: Theme;
  rows?: number;
  /** Index hits that every all-sessions search answers with. */
  indexHits?: SearchHit[];
}

/** Opens the picker on the sample session with a fake TUI, the way /find and /find-all do. */
export function openFinder(setup: OpenFinderSetup) {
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
  const index = {
    searcher: {
      search: () => Promise.resolve({ hits: indexHits, truncated: false, sessionsWithMore: [] }),
    },
    updater: {
      isRunning: false,
      progress: undefined,
      onProgress: () => () => {},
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
  return { overlay, renderRequests: fake.renderRequests };
}

/** Lets the fake index answer. */
export function settle(): Promise<void> {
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
    assert.ok(visibleWidth(line) <= width, `line wider than ${width}: ${JSON.stringify(line)}`);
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
  before(() => {
    mock.timers.enable({ apis: ["Date"], now: NOW });
  });
  after(() => {
    mock.timers.reset();
  });

  for (const [name, setup, keys, width] of STATES) {
    test(`renders ${name}`, async (t) => {
      t.assert.snapshot(await renderAfter(setup, keys, width));
    });
  }
});
