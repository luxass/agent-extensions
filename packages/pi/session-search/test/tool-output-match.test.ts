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
import { assistantEntry, toolResultEntry } from "./fixtures.ts";
import { toolTranscript } from "./tool-transcript.ts";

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

const target = buildRevealTarget([call, result], hit, QUERY)!;

const MESSAGE_ROWS = ["Running the tests.", ""];
const TOOL_HEADER_ROWS = ["", "$ pnpm test", ""];
/** Rows of the tool output before its first output line. */
const OUTPUT_START = MESSAGE_ROWS.length + TOOL_HEADER_ROWS.length;
/** Pi keeps two rows above the revealed line. */
const ROWS_ABOVE = 2;

async function revealOutput(output: string[]) {
  const transcript = toolTranscript({
    toolCallId: "call-a1-0",
    messageRows: MESSAGE_ROWS,
    collapsed: [
      ...TOOL_HEADER_ROWS,
      "... (104 earlier lines, ctrl+o to expand)",
      ...OUTPUT_LINES.slice(-5),
    ],
    expanded: [...TOOL_HEADER_ROWS, ...output],
  });
  const notices: string[] = [];
  const statuses: { text: string | undefined; at: number }[] = [];
  const ui: RevealUi = {
    notify: (message) => notices.push(message),
    setStatus: (_key, text) => statuses.push({ text, at: Date.now() }),
  };
  const pending = revealTargetAndReport(ui, transcript.tui, target, false);
  await vi.runAllTimersAsync();
  await pending;
  return { row: transcript.scrolledTo(), notices, statuses };
}

describe("the needle for a multi-term match", () => {
  it("comes from the line where the terms match, not the first 'a' in the text", () => {
    const text = OUTPUT_LINES.join("\n");
    const at = bestMatchIndex(text, termPatterns(parseQuery(QUERY)));
    expect(text.slice(at)).toMatch(/^re-indexes a file that shrank/);
  });

  it("matches the first match for a single term", () => {
    const text = "one needle\ntwo needle";
    expect(bestMatchIndex(text, termPatterns(parseQuery("needle")))).toBe(4);
  });

  it("marks the match needle as pinpointing it, and the message start as not", () => {
    expect(target.identity).toStrictEqual({ toolCallId: "call-a1-0" });
    expect(target.needles.map((needle) => [needle.text, needle.pinpoints])).toStrictEqual([
      ["re-indexes a file that shrank (8.130724ms)", true],
      ["▶ CurrentSessionSearcher", false],
    ]);
  });
});

describe("opening a match deep inside collapsed tool output", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("scrolls to the matched row and clears the footer after the notice period", async () => {
    const { row, notices, statuses } = await revealOutput(OUTPUT_LINES);
    expect(row).toBe(OUTPUT_START + MATCHED_LINE_INDEX - ROWS_ABOVE);
    expect(notices).toHaveLength(1);
    expect(notices[0] ?? "").toMatch(/^Expanded that tool output/u);
    expect(statuses.map(({ text }) => text)).toStrictEqual([notices[0], undefined]);
    expect(statuses[1]!.at - statuses[0]!.at).toBe(REVEAL_STATUS_MS);
  });

  it("reports a miss after expanding instead of landing on the message start", async () => {
    // The expanded output renders the first line but not the matched one.
    const withoutMatch = OUTPUT_LINES.filter((line) => line !== MATCHED_LINE);
    const { row, notices, statuses } = await revealOutput(withoutMatch);
    expect(row, "shows the message start").toBe(OUTPUT_START - ROWS_ABOVE);
    expect(notices).toHaveLength(1);
    expect(notices[0] ?? "").toMatch(/^Expanded tool output, but could not find the match/u);
    expect(statuses.map(({ text }) => text)).toStrictEqual([notices[0], undefined]);
  });
});
