import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanForDisplay, kindLabel, previewLines, relativeAge, sessionLabel, snippetLine, truncateStart } from "../display-text.ts";
import type { SearchHit } from "../hits.ts";
import { windowAroundMatch } from "../hits.ts";
import { branchTipOf, transcriptNeedles } from "../open-match.ts";
import { parseQuery, termPatterns } from "../query.ts";
import { locateRow, normalizeForComparison, revealInTranscript } from "../transcript-scroll.ts";

const mark = (part: string): string => `[${part}]`;

function hitWith(text: string, overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    sessionFile: "/tmp/s.jsonl",
    sessionId: "s",
    cwd: "/home/me/project",
    entryId: "e1",
    part: 0,
    kind: "assistant",
    timestamp: 0,
    onActiveBranch: true,
    text,
    clippedStart: false,
    clippedEnd: false,
    fuzzy: false,
    ...overrides,
  };
}

describe("display text", () => {
  it("labels kinds and shortens namespaced tool names", () => {
    assert.equal(kindLabel({ kind: "toolCall", toolName: "mcp__tools__bash" }), "call bash");
    assert.equal(kindLabel({ kind: "toolResult", toolName: "read" }), "result read");
    assert.equal(kindLabel({ kind: "shell" }), "shell");
  });

  it("formats ages compactly", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    assert.equal(relativeAge(now - 10_000, now), "now");
    assert.equal(relativeAge(now - 5 * 60_000, now), "5m");
    assert.equal(relativeAge(now - 3 * 3_600_000, now), "3h");
    assert.equal(relativeAge(now - 2 * 86_400_000, now), "2d");
    assert.equal(relativeAge(now - 400 * 86_400_000, now), "1y");
    assert.equal(relativeAge(0, now), "");
  });

  it("labels sessions by name, else by cwd with ~", () => {
    assert.equal(sessionLabel({ cwd: "/home/me/project" }, "/home/me"), "~/project");
    assert.equal(sessionLabel({ cwd: "/home/mex", sessionName: undefined }, "/home/me"), "/home/mex");
    assert.equal(sessionLabel({ cwd: "/x", sessionName: "Named" }, "/home/me"), "Named");
    assert.equal(truncateStart("/a/very/long/path", 8), "…ng/path");
  });

  it("removes escapes and control characters", () => {
    assert.equal(cleanForDisplay("\u001b[31mred\u001b[0m\tx\r\ny\u0007"), "red    x\ny");
  });

  it("builds a one-line snippet around the first match", () => {
    const text = `${"filler words here ".repeat(10)}the needle sits here\nand more`;
    const snippet = snippetLine(text, termPatterns(parseQuery("needle")), 40, mark);
    assert.ok(snippet.startsWith("…"));
    assert.match(snippet, /\[needle\]/u);
    assert.ok(!snippet.includes("\n"));
  });

  it("wraps the preview and reports the row of the first match", () => {
    const text = ["intro line", "second line", "here is the match", "after"].join("\n");
    const preview = previewLines(hitWith(text), termPatterns(parseQuery("match")), 40, mark);
    assert.equal(preview.firstMatchRow, 2);
    assert.equal(preview.lines[2], "here is the [match]");
  });

  it("keeps a window around the match in long texts", () => {
    const text = `${"a".repeat(10_000)}\nTARGET line\n${"b".repeat(10_000)}`;
    const window = windowAroundMatch(text, termPatterns(parseQuery("TARGET")), 1000);
    assert.equal(window.text.length, 1000);
    assert.ok(window.text.startsWith("TARGET"));
    assert.equal(window.clippedStart, true);
    assert.equal(window.clippedEnd, true);
  });
});

describe("opening a match", () => {
  it("finds the newest leaf below an entry", () => {
    const entries = [
      { id: "root", parentId: null },
      { id: "a", parentId: "root" },
      { id: "b", parentId: "root" },
      { id: "b1", parentId: "b" },
      { id: "a1", parentId: "a" },
      { id: "a2", parentId: "a" },
    ];
    assert.equal(branchTipOf(entries, "a"), "a2");
    assert.equal(branchTipOf(entries, "root"), "a2");
    assert.equal(branchTipOf(entries, "b"), "b1");
    assert.equal(branchTipOf(entries, "a1"), "a1");
  });

  it("chooses transcript needles from the match, the call argument, and the start", () => {
    const needles = transcriptNeedles(hitWith("Intro text\nThe retry loop backs off twice."), "retry");
    assert.deepEqual(needles, ["retry loop backs off twice.", "Intro text"]);
    const call = transcriptNeedles(hitWith("bash git status --short", { kind: "toolCall", toolName: "bash" }), "");
    assert.deepEqual(call, ["git status --short", "bash git status --short"]);
  });
});

describe("transcript reveal", () => {
  const rows = [
    "\u001b[1m You \u001b[0m",
    " The **retry** loop",
    " backs off twice.",
    "",
    " Later the retry loop",
    " backs off again.",
  ];

  it("normalizes Markdown markers, escapes, and spacing", () => {
    assert.equal(normalizeForComparison("  The **Retry**\n loop "), "the retry loop");
  });

  it("finds the row of a needle that wraps across rows", () => {
    assert.equal(locateRow(rows, "retry loop backs off", 0), 1);
    assert.equal(locateRow(rows, "retry loop backs off", 1), 4);
    assert.equal(locateRow(rows, "retry loop backs off", 9), 4, "clamps to the last occurrence");
    assert.equal(locateRow(rows, "not present", 0), undefined);
  });

  it("reports unsupported without a fullscreen renderer and never throws", async () => {
    assert.equal(await revealInTranscript(undefined, { needles: ["x"], occurrence: 0 }, false), "unsupported");
    const regular = { mode: "regular", requestRender() {} } as never;
    assert.equal(await revealInTranscript(regular, { needles: ["x"], occurrence: 0 }, false), "unsupported");
    const broken = {
      mode: "fullscreen",
      requestRender() {},
      get currentLayout(): never {
        throw new Error("internal change");
      },
    } as never;
    assert.equal(await revealInTranscript(broken, { needles: ["x"], occurrence: 0 }, false), "unsupported");
  });

  it("scrolls the primary scroll view when the layout is available", async () => {
    let scrolledTo = -1;
    const scrollView = {
      scrollTo(row: number) {
        scrolledTo = row;
      },
    };
    const tui = {
      mode: "fullscreen",
      requestRender() {},
      currentLayout: {
        primaryScrollView: scrollView,
        root: { children: [{ scrollView, scrollContentLines: rows, children: [] }] },
      },
    } as never;
    assert.equal(await revealInTranscript(tui, { needles: ["later the retry"], occurrence: 0 }, false), "revealed");
    assert.equal(scrolledTo, 2);
  });
});
