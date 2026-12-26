/**
 * Regression tests for opening a match deep inside long, collapsed tool
 * output, modeled on a real session: a bash result of about 110 lines of
 * `node --test` output, searched with a multi-term query that includes "a".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SearchHit } from "../src/hits.ts";
import {
  buildRevealTarget,
  REVEAL_STATUS_MS,
  type RevealUi,
  revealTargetAndReport,
} from "../src/open-match.ts";
import { bestMatchIndex, parseQuery, termPatterns } from "../src/query.ts";
import type { RevealTarget } from "../src/transcript-scroll.ts";
import { assistantEntry, toolResultEntry } from "./fixtures.ts";

const QUERY = "re-indexes a file that shrank (8.13";
const MATCHED_LINE = "  ✔ re-indexes a file that shrank (8.130724ms)";
const MATCHED_LINE_INDEX = 86;

/** Test runner output like the real tool result: the match is line 86 of 109. */
function testRunnerOutput(): string[] {
  const lines = ["▶ CurrentSessionSearcher"];
  while (lines.length < MATCHED_LINE_INDEX) {
    lines.push(`  ✔ searches every branch and marks hits, case ${lines.length} (2.029043ms)`);
  }
  lines.push(MATCHED_LINE);
  while (lines.length < 109) {
    lines.push(`  ✔ another passing test number ${lines.length} (0.730947ms)`);
  }
  return lines;
}

const OUTPUT_LINES = testRunnerOutput();
const call = assistantEntry("a1", null, "Running the tests.", [
  { name: "bash", arguments: { command: "pnpm test" } },
]);
const result = toolResultEntry("r1", "a1", "bash", OUTPUT_LINES.join("\n"));
const hit: SearchHit = {
  sessionFile: "/tmp/s.jsonl",
  sessionId: "s",
  cwd: "/home/me",
  entryId: "r1",
  part: 0,
  kind: "toolResult",
  toolName: "bash",
  timestamp: 0,
  onActiveBranch: true,
  text: OUTPUT_LINES.join("\n"),
  clippedStart: false,
  clippedEnd: false,
  fuzzy: false,
};

function realTarget(): RevealTarget {
  const target = buildRevealTarget([call, result], hit, QUERY);
  if (target === undefined) expect.fail("Missing target");
  return target;
}

const MESSAGE_ROWS = ["Running the tests.", ""];
const TOOL_HEADER_ROWS = ["", "$ pnpm test", ""];
/** Rows of the tool output before its first output line. */
const OUTPUT_START = MESSAGE_ROWS.length + TOOL_HEADER_ROWS.length;
/** Pi keeps two rows above the revealed line. */
const ROWS_ABOVE = 2;

interface FakeTranscript {
  tui: never;
  scrolledTo: () => number | undefined;
}

/**
 * A fullscreen layout with an assistant message and its bash tool component.
 * Collapsed, the tool shows only its last lines, as pi's bash renderer does.
 * Expanded, it shows `expandedOutput`. The layout is rebuilt on every read.
 */
function fakeTranscript(expandedOutput: string[]): FakeTranscript {
  let scrolledTo: number | undefined;
  const tool: Record<string, unknown> = { toolCallId: "call-a1-0", expanded: false };
  tool.setExpanded = (value: boolean) => {
    tool.expanded = value;
  };
  const scrollView = {
    scrollTo(row: number) {
      scrolledTo = row;
    },
  };
  const message = { messageId: "a1" };
  const tui = {
    mode: "fullscreen",
    requestRender() {},
    get currentLayout() {
      const outputRows =
        tool.expanded === true
          ? expandedOutput
          : ["... (104 earlier lines, ctrl+o to expand)", ...OUTPUT_LINES.slice(-5)];
      const toolRows = [...TOOL_HEADER_ROWS, ...outputRows];
      const rows = [...MESSAGE_ROWS, ...toolRows];
      const content = {
        childLines: {
          children: [message, tool],
          parts: [MESSAGE_ROWS, toolRows],
          lines: rows,
        },
      };
      return {
        primaryScrollView: scrollView,
        root: {
          children: [
            {
              scrollView,
              scrollContentLines: rows,
              children: [{ component: content, children: [] }],
            },
          ],
        },
      };
    },
  };
  return { tui: tui as never, scrolledTo: () => scrolledTo };
}

interface FakeUi extends RevealUi {
  notices: string[];
  statuses: Array<string | undefined>;
}

function fakeUi(): FakeUi {
  const notices: string[] = [];
  const statuses: Array<string | undefined> = [];
  return {
    notices,
    statuses,
    notify(message: string) {
      notices.push(message);
    },
    setStatus(_key: string, text: string | undefined) {
      statuses.push(text);
    },
  };
}

/** Runs a promise to completion while advancing the mocked timers it waits on. */
async function runWithTimers<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => {
    settled = true;
  });
  for (let step = 0; step < 200; step += 1) {
    if (settled) {
      break;
    }
    await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(50);
  }
  return tracked;
}

describe("the needle for a multi-term match", () => {
  it("comes from the line where the terms match, not the first 'a' in the text", () => {
    const text = OUTPUT_LINES.join("\n");
    const at = bestMatchIndex(text, termPatterns(parseQuery(QUERY)));
    expect(text.slice(at).startsWith("re-indexes a file that shrank")).toBeTruthy();
  });

  it("matches the first match for a single term", () => {
    const text = "one needle\ntwo needle";
    expect(bestMatchIndex(text, termPatterns(parseQuery("needle")))).toBe(4);
  });

  it("marks the match needle as pinpointing it, and the message start as not", () => {
    const target = realTarget();
    expect(target.identity).toStrictEqual({ toolCallId: "call-a1-0" });
    expect(target.needles.map((needle) => [needle.text, needle.pinpoints])).toStrictEqual([
      ["re-indexes a file that shrank (8.130724ms)", true],
      ["▶ CurrentSessionSearcher", false],
    ]);
  });
});

describe("opening a match deep inside collapsed tool output", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("expands the output and lands on the matched row, far below the tool's top", async () => {
    const transcript = fakeTranscript(OUTPUT_LINES);
    const ui = fakeUi();
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, realTarget(), false));
    expect(transcript.scrolledTo()).toBe(OUTPUT_START + MATCHED_LINE_INDEX - ROWS_ABOVE);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded that tool output/u);
    expect(ui.statuses, "the notice also shows in the footer").toStrictEqual([ui.notices[0]]);
  });

  it("clears the footer notice after a while", async () => {
    const transcript = fakeTranscript(OUTPUT_LINES);
    const ui = fakeUi();
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, realTarget(), false));
    vi.advanceTimersByTime(REVEAL_STATUS_MS);
    expect(ui.statuses).toStrictEqual([ui.notices[0], undefined]);
  });

  it("reports a miss after expanding instead of landing on the message start", async () => {
    // The expanded output renders the first line but not the matched one.
    const withoutMatch = OUTPUT_LINES.filter((line) => line !== MATCHED_LINE);
    const transcript = fakeTranscript(withoutMatch);
    const ui = fakeUi();
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, realTarget(), false));
    expect(transcript.scrolledTo(), "shows the message start").toBe(OUTPUT_START - ROWS_ABOVE);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded tool output, but could not find the match/u);
    expect(ui.statuses).toStrictEqual([ui.notices[0]]);
  });
});
