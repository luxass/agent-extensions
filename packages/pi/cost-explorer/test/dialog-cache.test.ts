import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { analyze, type Analysis } from "../src/analysis.ts";
import { countingTheme, KEYS, openDialog, sampleSession } from "./fixtures.ts";

process.env.TZ = "UTC";

const WIDTH = 100;

function analysisOf(prompts: number, requestsPerPrompt: number): Analysis {
  const { entries, branchIds } = sampleSession(prompts, requestsPerPrompt);
  return analyze(entries, branchIds);
}

/** Styling calls made while running `step`. The fake theme counts them. */
function countCalls(counter: ReturnType<typeof countingTheme>, step: () => void): number {
  counter.reset();
  step();
  return counter.calls();
}

/** Theme calls for opening the dialog, pressing `keys`, and rendering after each one. */
function callsToShow(analysis: Analysis, keys: readonly string[]): number {
  const counter = countingTheme();
  const { dialog } = openDialog({ analysis, theme: counter.theme });
  return countCalls(counter, () => {
    dialog.render(WIDTH);
    for (const key of keys) {
      dialog.handleInput(key);
      dialog.render(WIDTH);
    }
  });
}

describe("cost dialog rendering work", () => {
  // A list is formatted one row at a time, so its cost shows in the number of styling calls.
  const small = analysisOf(20, 8);
  const large = analysisOf(400, 8);

  test("formats only the visible rows, however long the list is", () => {
    assert.ok(large.records.length > 10 * small.records.length);
    for (const keys of [["5"], ["5", KEYS.pageDown, KEYS.down], ["5", KEYS.enter]]) {
      // The first pages hold the same requests, so the work must match exactly.
      assert.equal(callsToShow(large, keys), callsToShow(small, keys), `keys ${keys.join(" ")}`);
    }
    // Both counts include the overview shown first. Formatting all 3,968 requests or all 400
    // prompts, at two to four styling calls a row, would take over 8,000 and 1,200.
    assert.ok(callsToShow(large, ["5"]) < 600);
    assert.ok(callsToShow(large, ["3"]) < 600);
  });

  test("reuses formatted rows when a key only moves the selection", () => {
    const counter = countingTheme();
    const { dialog } = openDialog({ analysis: large, theme: counter.theme });
    dialog.handleInput("5");
    dialog.render(WIDTH);

    const rerender = countCalls(counter, () => dialog.render(WIDTH));
    const moveDown = countCalls(counter, () => {
      dialog.handleInput(KEYS.down);
      dialog.render(WIDTH);
    });
    // Moving within the page restyles only the frame and the highlighted row.
    assert.equal(moveDown, rerender);

    // Going back to rows already shown formats nothing new either.
    dialog.handleInput(KEYS.pageDown);
    dialog.render(WIDTH);
    const pageBack = countCalls(counter, () => {
      dialog.handleInput(KEYS.pageUp);
      dialog.render(WIDTH);
    });
    assert.equal(pageBack, rerender);
  });

  test("keeps each tab's screen while switching tabs", () => {
    const counter = countingTheme();
    const { dialog } = openDialog({ analysis: large, theme: counter.theme });
    const tabs = ["1", "2", "3", "4", "5"];
    for (const tab of tabs) {
      dialog.handleInput(tab);
      dialog.render(WIDTH);
    }
    for (const [index, tab] of tabs.entries()) {
      dialog.handleInput(tab);
      const rerender = countCalls(counter, () => dialog.render(WIDTH));
      dialog.handleInput(tabs[(index + 1) % tabs.length]!);
      dialog.render(WIDTH);
      // Coming back to a tab styles only the frame, as a plain re-render does.
      const comeBack = countCalls(counter, () => {
        dialog.handleInput(tab);
        dialog.render(WIDTH);
      });
      assert.equal(comeBack, rerender, `tab ${tab}`);
      // The frame takes about a hundred calls. Rebuilding a list would add thousands.
      assert.ok(rerender < 300, `tab ${tab} took ${rerender} calls`);
    }
  });

  test("loads the analysis once per open, and again only on b, r, or refresh", () => {
    const { dialog, loads } = openDialog();
    for (const key of ["2", "3", KEYS.down, KEYS.enter, KEYS.escape, "5", "s", KEYS.end]) {
      dialog.handleInput(key);
      dialog.render(WIDTH);
    }
    assert.equal(loads(), 1);
    dialog.handleInput("b");
    dialog.handleInput("r");
    dialog.refresh();
    assert.equal(loads(), 4);
  });

  test("renders a list of 150,000 requests", () => {
    const base = analysisOf(4, 3);
    const records = Array.from({ length: 150_000 }, (_, index) => ({
      ...base.records[index % base.records.length]!,
      entryId: `request-${index}`,
    }));
    const huge: Analysis = {
      ...base,
      records,
      recordsById: new Map(records.map((record) => [record.entryId, record])),
    };
    const counter = countingTheme();
    const { dialog } = openDialog({ analysis: huge, theme: counter.theme });
    dialog.handleInput("5");
    const calls = countCalls(counter, () => {
      dialog.render(WIDTH);
      dialog.handleInput(KEYS.end);
      dialog.render(WIDTH);
    });
    const lines = dialog.render(WIDTH);
    assert.match(lines.at(-1)!, /150000 \/ 150000/);
    assert.ok(calls < 600, `${calls} styling calls`);
  });
});

/** A fresh dialog's output after `keys`, for comparing with a dialog that reused its cache. */
function freshRender(keys: readonly string[], width: number, theme?: Theme): string[] {
  const { dialog } = openDialog({ theme });
  for (const key of keys) dialog.handleInput(key);
  return dialog.render(width);
}

describe("cost dialog screen cache", () => {
  test("rebuilds screens when the width changes", () => {
    const keys = ["5", KEYS.down, KEYS.down];
    const { dialog } = openDialog();
    for (const key of keys) dialog.handleInput(key);
    const wide = dialog.render(WIDTH);

    const narrow = dialog.render(70);
    for (const line of narrow) assert.equal(visibleWidth(line), 70);
    assert.deepEqual(narrow, freshRender(keys, 70));

    assert.deepEqual(dialog.render(WIDTH), wide);
  });

  test("rebuilds screens when the width changes between a key and the render", () => {
    const { dialog } = openDialog();
    dialog.handleInput("3");
    dialog.render(WIDTH);
    dialog.handleInput(KEYS.down);
    assert.deepEqual(dialog.render(64), freshRender(["3", KEYS.down], 64));
  });

  test("rebuilds screens on invalidate, which Pi calls when the theme changes", () => {
    let dark = true;
    const counter = countingTheme();
    // Switching to light draws all text in one color, so every styled line changes.
    const theme = {
      fg: (color: ThemeColor, text: string) => counter.theme.fg(dark ? color : "text", text),
      bg: (color: ThemeBg, text: string) => counter.theme.bg(color, text),
      bold: (text: string) => counter.theme.bold(text),
    } as unknown as Theme;
    const { dialog } = openDialog({ theme });
    dialog.handleInput("5");
    const before = dialog.render(WIDTH);

    dark = false;
    dialog.invalidate();
    const after = dialog.render(WIDTH);
    assert.notDeepEqual(after, before);
    assert.deepEqual(after, freshRender(["5"], WIDTH, theme));
  });

  test("rebuilds screens with the new analysis on refresh", () => {
    const grown = analysisOf(30, 2);
    const expected = openDialog({ analysis: grown }).dialog.render(WIDTH);

    // The session grows under an open dialog, as it does when a turn ends.
    let current = analysisOf(3, 2);
    const { dialog } = openDialog({ analysis: () => current });
    assert.notDeepEqual(dialog.render(WIDTH), expected);
    current = grown;
    dialog.refresh();
    assert.deepEqual(dialog.render(WIDTH), expected);
  });
});

describe("analysis lookups", () => {
  test("indexes every record and turn by id", () => {
    const analysis = analysisOf(12, 3);
    assert.equal(analysis.recordsById.size, analysis.records.length);
    for (const record of analysis.records) {
      assert.equal(analysis.recordsById.get(record.entryId), record);
    }
    assert.equal(analysis.turnsById.size, analysis.turns.length);
    for (const turn of analysis.turns) assert.equal(analysis.turnsById.get(turn.id), turn);
  });
});
