import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import {
  cleanForDisplay,
  kindLabel,
  previewLines,
  relativeAge,
  sessionLabel,
  snippetLine,
  truncateStart,
} from "../src/display-text.ts";
import type { SearchHit } from "../src/hits.ts";
import { windowAroundMatch } from "../src/hits.ts";
import {
  branchTipOf,
  buildRevealTarget,
  transcriptIdentity,
  transcriptNeedles,
} from "../src/open-match.ts";
import { parseQuery, termPatterns } from "../src/query.ts";
import {
  findComponentRows,
  locateRow,
  locateTarget,
  normalizeForComparison,
  type RevealTarget,
  revealInTranscript,
} from "../src/transcript-scroll.ts";
import { assistantEntry, toolResultEntry, userEntry } from "./fixtures.ts";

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
    assert.equal(
      sessionLabel({ cwd: "/home/mex", sessionName: undefined }, "/home/me"),
      "/home/mex",
    );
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
    const needles = transcriptNeedles(
      hitWith("Intro text\nThe retry loop backs off twice."),
      "retry",
    );
    assert.deepEqual(needles, ["retry loop backs off twice.", "Intro text"]);
    const call = transcriptNeedles(
      hitWith("bash git status --short", { kind: "toolCall", toolName: "bash" }),
      "",
    );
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
    assert.equal(
      locateRow(rows, "retry loop backs off", 9),
      undefined,
      "a missing occurrence is a miss, not the last one",
    );
    assert.equal(locateRow(rows, "not present", 0), undefined);
  });

  const xTarget: RevealTarget = { needles: [{ text: "x", occurrence: 0, occurrenceInMessage: 0 }] };

  it("reports unsupported without a fullscreen renderer and never throws", async () => {
    assert.equal(await revealInTranscript(undefined, xTarget, false), "unsupported");
    const regular = { mode: "regular", requestRender() {} } as never;
    assert.equal(await revealInTranscript(regular, xTarget, false), "unsupported");
    const broken = {
      mode: "fullscreen",
      requestRender() {},
      get currentLayout(): never {
        throw new Error("internal change");
      },
    } as never;
    assert.equal(await revealInTranscript(broken, xTarget, false), "unsupported");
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
    const target: RevealTarget = {
      needles: [{ text: "later the retry", occurrence: 0, occurrenceInMessage: 0 }],
    };
    assert.equal(await revealInTranscript(tui, target, false), "revealed");
    assert.equal(scrolledTo, 2);
  });
});

function plain(part: string): string {
  return part;
}

describe("snippets and previews keep the match visible", () => {
  it("shows a line whole when it fits, even with the match at the end", () => {
    const text = "kubectl rollout status deploy/zebra";
    const snippet = snippetLine(text, termPatterns(parseQuery("zebra")), 52, plain);
    assert.equal(snippet, text);
  });

  it("budgets snippet context in columns, so a narrow snippet still shows the match", () => {
    // No space close before the match, so a word boundary cannot shorten the lead.
    const text = "see /usr/local/share/something/deeper/needle.txt for details";
    const patterns = termPatterns(parseQuery("needle"));
    for (const width of [10, 12, 16, 24, 30]) {
      const snippet = snippetLine(text, patterns, width, plain);
      assert.ok(visibleWidth(snippet) <= width, `snippet wider than ${width}: ${snippet}`);
      assert.match(snippet, /needle/u, `match hidden at width ${width}: ${snippet}`);
    }
  });

  it("counts wide characters by their columns in the snippet lead", () => {
    const text = `${"漢字".repeat(20)} needle`;
    const snippet = snippetLine(text, termPatterns(parseQuery("needle")), 12, plain);
    assert.ok(visibleWidth(snippet) <= 12);
    assert.match(snippet, /needle/u);
  });

  it("reports the wrapped row of the match, not the start of its logical line", () => {
    const text = `${"word ".repeat(20)}match here`;
    const preview = previewLines(hitWith(text), termPatterns(parseQuery("match")), 20, mark);
    assert.ok(preview.firstMatchRow > 0);
    assert.match(preview.lines[preview.firstMatchRow] ?? "", /\[match\]/u);
    assert.doesNotMatch(preview.lines[preview.firstMatchRow - 1] ?? "", /match/u);
  });

  it("counts the leading ellipsis row of a clipped preview", () => {
    const text = `${"word ".repeat(20)}match`;
    const preview = previewLines(
      hitWith(text, { clippedStart: true }),
      termPatterns(parseQuery("match")),
      20,
      mark,
    );
    assert.equal(preview.lines[0], "…");
    assert.match(preview.lines[preview.firstMatchRow] ?? "", /\[match\]/u);
  });
});

/** A stand-in for a pi-tui Container with the row cache it keeps from its last render. */
function container(
  children: Array<{ component: Record<string, unknown>; rows: string[] }>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...extra,
    childLines: {
      children: children.map((child) => child.component),
      parts: children.map((child) => child.rows),
      lines: children.flatMap((child) => child.rows),
    },
  };
}

describe("reveal finds the right message", () => {
  it("counts the occurrence of every needle on its own", () => {
    const entries = [
      userEntry("u1", null, "Intro text one"),
      assistantEntry("a1", "u1", "Intro text two"),
      userEntry("u2", "a1", "Intro text\nThe retry loop backs off"),
    ];
    const hit = hitWith("Intro text\nThe retry loop backs off", { entryId: "u2", kind: "user" });
    const target = buildRevealTarget(entries, hit, "retry");
    assert.ok(target !== undefined);
    assert.deepEqual(
      target.needles.map((needle) => [needle.text, needle.occurrence]),
      [
        ["retry loop backs off", 0],
        ["Intro text", 2],
      ],
    );
    // The match text renders differently, so only the start of the message is found.
    const rows = [
      "Intro text one",
      "",
      "Intro text two",
      "",
      "Intro text",
      "The retry loop, backs off",
    ];
    assert.deepEqual(locateTarget(rows, undefined, { needles: target.needles }), { row: 4 });
  });

  it("counts occurrences inside the message before the match", () => {
    const entries = [userEntry("u1", null, "Before: retry later.\nAgain retry later.")];
    const hit = hitWith("Before: retry later.\nAgain retry later.", {
      entryId: "u1",
      kind: "user",
    });
    const target = buildRevealTarget(entries, hit, "again");
    assert.ok(target !== undefined);
    assert.equal(target.needles[0]?.text, "Again retry later.");
    assert.equal(target.needles[0]?.occurrence, 0);
  });

  it("reports a miss when a needle occurs fewer times than needed", () => {
    const target: RevealTarget = {
      needles: [{ text: "retry", occurrence: 3, occurrenceInMessage: 0 }],
    };
    assert.equal(locateTarget(["retry", "retry"], undefined, target), undefined);
  });

  it("returns undefined for entries the transcript does not render", () => {
    assert.equal(
      buildRevealTarget(
        [userEntry("u1", null, "hello there")],
        hitWith("x", { entryId: "gone" }),
        "x",
      ),
      undefined,
    );
  });

  it("derives message and tool call identities from the entry", () => {
    const assistant = assistantEntry("a1", null, "Running two commands", [
      { name: "bash", arguments: { command: "ls" } },
      { name: "bash", arguments: { command: "pwd" } },
    ]);
    assert.deepEqual(transcriptIdentity(assistant, { entryId: "a1", kind: "assistant", part: 0 }), {
      messageId: "a1",
    });
    assert.deepEqual(transcriptIdentity(assistant, { entryId: "a1", kind: "toolCall", part: 2 }), {
      toolCallId: "call-a1-1",
    });
    const callsOnly = assistantEntry("a2", null, "", [
      { name: "bash", arguments: { command: "ls" } },
    ]);
    assert.deepEqual(transcriptIdentity(callsOnly, { entryId: "a2", kind: "toolCall", part: 0 }), {
      toolCallId: "call-a2-0",
    });
    const result = toolResultEntry("r1", "a1", "bash", "file.txt");
    assert.deepEqual(transcriptIdentity(result, { entryId: "r1", kind: "toolResult", part: 0 }), {
      toolCallId: "call-a1-0",
    });
    assert.equal(transcriptIdentity(result, { entryId: "r1", kind: "shell", part: 0 }), undefined);
  });

  it("prefers the component with the message id over an earlier text match", () => {
    const header = { component: {}, rows: ["pi header"] };
    const first = { component: { messageId: "u1" }, rows: ["same words here", ""] };
    const second = { component: { messageId: "a1" }, rows: ["intro", "same words here"] };
    const chat = container([first, second]);
    const content = container([header, { component: chat, rows: [...first.rows, ...second.rows] }]);
    const rows = [...header.rows, ...first.rows, ...second.rows];
    assert.deepEqual(findComponentRows(content, rows.length, { messageId: "a1" }), {
      start: 3,
      count: 2,
      component: second.component,
    });
    const target: RevealTarget = {
      identity: { messageId: "a1" },
      // A text-only count that would pick the first message.
      needles: [{ text: "same words here", occurrence: 0, occurrenceInMessage: 0 }],
    };
    assert.deepEqual(
      locateTarget(rows, content, target),
      { row: 4 },
      "the match row inside the identified message",
    );
    const notInside: RevealTarget = {
      identity: { messageId: "a1" },
      needles: [{ text: "absent", occurrence: 0, occurrenceInMessage: 0 }],
    };
    assert.deepEqual(
      locateTarget(rows, content, notInside),
      { row: 3 },
      "the start of the identified message, not hidden tool output",
    );
  });

  it("finds tool components by tool call id", () => {
    const tool = { component: { toolCallId: "call-7" }, rows: ["", "$ ls", "file.txt"] };
    const content = container([{ component: { messageId: "a1" }, rows: ["text"] }, tool]);
    assert.deepEqual(findComponentRows(content, 4, { toolCallId: "call-7" }), {
      start: 1,
      count: 3,
      component: tool.component,
    });
  });

  it("reports a tool component whose rows do not show the match as hiding it", () => {
    const tool = { component: { toolCallId: "call-7" }, rows: ["", "$ ls", "file.txt"] };
    const content = container([{ component: { messageId: "a1" }, rows: ["text"] }, tool]);
    const rows = ["text", ...tool.rows];
    const target: RevealTarget = {
      identity: { toolCallId: "call-7" },
      needles: [{ text: "secret.txt", occurrence: 0, occurrenceInMessage: 0 }],
    };
    assert.deepEqual(locateTarget(rows, content, target), {
      row: 1,
      hiddenInTool: tool.component,
    });
  });

  it("ignores a row cache that does not add up to the rendered rows", () => {
    const content = container([{ component: { messageId: "a1" }, rows: ["one"] }]);
    assert.equal(findComponentRows(content, 5, { messageId: "a1" }), undefined);
  });

  it("scrolls to the identified component through the fullscreen layout", async () => {
    let scrolledTo = -1;
    const scrollView = {
      scrollTo(row: number) {
        scrolledTo = row;
      },
    };
    const parts = [
      { component: { messageId: "u1" }, rows: ["hello", "", "", ""] },
      { component: { messageId: "u2" }, rows: ["hello", ""] },
    ];
    const content = container(parts);
    const rows = parts.flatMap((part) => part.rows);
    const tui = {
      mode: "fullscreen",
      requestRender() {},
      currentLayout: {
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
      },
    } as never;
    const target: RevealTarget = {
      identity: { messageId: "u2" },
      needles: [{ text: "hello", occurrence: 0, occurrenceInMessage: 0 }],
    };
    assert.equal(await revealInTranscript(tui, target, false), "revealed");
    assert.equal(scrolledTo, 4 - 2);
  });
});
