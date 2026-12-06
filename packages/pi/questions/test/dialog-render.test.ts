import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import { click, KEYS, openDialog } from "./fixtures.ts";

/**
 * The dialog's rendered lines after a sequence of keys. Snapshots of these lock in the exact
 * output, styling included, so changes to how the dialog builds its body cannot change what it
 * shows. Update them with `node --test --test-update-snapshots` only for intended changes.
 */
function renderAfter(keys: readonly string[], width: number, rows = 40): string[] {
  const { dialog } = openDialog({ rows });
  let lines = dialog.render(width);
  for (const key of keys) {
    dialog.handleInput(key);
    lines = dialog.render(width);
  }
  for (const line of lines) {
    assert.equal(visibleWidth(line), width, `line is not ${width} wide: ${JSON.stringify(line)}`);
  }
  return lines;
}

const SIDE_BY_SIDE = 120;
const STACKED = 80;

const STATES: [name: string, keys: string[], width: number, rows?: number][] = [
  ["a long preview beside the choices", [], SIDE_BY_SIDE],
  ["a short preview beside the choices", [KEYS.down], SIDE_BY_SIDE],
  ["an option without a preview", [KEYS.down, KEYS.down], SIDE_BY_SIDE],
  ["the custom answer editor", [KEYS.down, KEYS.down, KEYS.down, "a", "b"], SIDE_BY_SIDE],
  ["the Next row", [KEYS.up], SIDE_BY_SIDE],
  ["a short terminal following the selection", [KEYS.down, KEYS.down], SIDE_BY_SIDE, 16],
  ["a short terminal at the Next row", [KEYS.up], SIDE_BY_SIDE, 16],
  ["a short terminal beside a preview", [KEYS.down], SIDE_BY_SIDE, 16],
  ["a short terminal back at the top", [KEYS.up, KEYS.down], SIDE_BY_SIDE, 16],
  ["a preview below the choices", [], STACKED],
  ["a short preview below the choices", [KEYS.down], STACKED],
  ["a short terminal with the preview below", [KEYS.down], STACKED, 16],
  ["the full preview", ["p"], SIDE_BY_SIDE],
  ["the multi-select question", [KEYS.tab, KEYS.down, " "], SIDE_BY_SIDE],
  ["a chosen answer", ["2", KEYS.left], SIDE_BY_SIDE],
  ["the review tab", ["1", KEYS.tab], SIDE_BY_SIDE],
  ["a short review tab at Cancel", ["1", KEYS.tab, KEYS.down], SIDE_BY_SIDE, 16],
];

describe("question dialog output", () => {
  for (const [name, keys, width, rows] of STATES) {
    test(`renders ${name}`, (t) => {
      t.assert.snapshot(renderAfter(keys, width, rows));
    });
  }
});

/** The screen row of the first line that contains `text`. */
function rowOf(lines: readonly string[], text: string): number {
  const row = lines.findIndex((line) => line.includes(text));
  assert.notEqual(row, -1, `no line contains ${text}`);
  return row;
}

describe("question dialog mouse", () => {
  for (const width of [SIDE_BY_SIDE, STACKED]) {
    test(`clicking an option chooses it at width ${width}`, () => {
      const { dialog } = openDialog();
      const lines = dialog.render(width);
      click(dialog, 6, rowOf(lines, "2  Embedded key-value store"), width);
      // A single-choice answer moves to the next tab. Go back to see the mark.
      dialog.handleInput(KEYS.left);
      assert.ok(rowOf(dialog.render(width), "● 2  Embedded key-value store") > 0);
    });
  }

  test("clicking Next and a review button reaches the result", () => {
    const { dialog, result } = openDialog();
    let lines = dialog.render(SIDE_BY_SIDE);
    click(dialog, 6, rowOf(lines, "1  SQLite on disk"), SIDE_BY_SIDE);
    lines = dialog.render(SIDE_BY_SIDE);
    click(dialog, 6, rowOf(lines, "Next"), SIDE_BY_SIDE);
    lines = dialog.render(SIDE_BY_SIDE);
    click(dialog, 6, rowOf(lines, "Submit answers"), SIDE_BY_SIDE);
    assert.equal(result()?.cancelled, false);
    assert.deepEqual(result()?.answers[0]?.selected, ["SQLite on disk"]);
  });
});
