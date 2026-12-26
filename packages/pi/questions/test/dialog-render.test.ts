import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { click, KEYS, openDialog } from "./fixtures.ts";

/**
 * The dialog's rendered lines after a sequence of keys. Snapshots of these lock in the exact
 * output, styling included, so changes to how the dialog builds its body cannot change what it
 * shows. For intentional changes, run `pnpm test dialog-render.test.ts --update` in this package.
 */
function renderAfter(keys: readonly string[], width: number, rows = 40): string[] {
  const { dialog } = openDialog({ rows });
  let lines = dialog.render(width);
  for (const key of keys) {
    dialog.handleInput(key);
    lines = dialog.render(width);
  }
  for (const line of lines) {
    expect(visibleWidth(line), `line is not ${width} wide: ${JSON.stringify(line)}`).toBe(width);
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
    it(`renders ${name}`, () => {
      expect(renderAfter(keys, width, rows)).toMatchSnapshot();
    });
  }
});

/** The screen row of the first line that contains `text`. */
function rowOf(lines: readonly string[], text: string): number {
  const row = lines.findIndex((line) => line.includes(text));
  expect(row, `no line contains ${text}`).not.toBe(-1);
  return row;
}

describe("question dialog mouse", () => {
  for (const width of [SIDE_BY_SIDE, STACKED]) {
    it(`clicking an option chooses it at width ${width}`, () => {
      const { dialog } = openDialog();
      const lines = dialog.render(width);
      click(dialog, 6, rowOf(lines, "2  Embedded key-value store"), width);
      // A single-choice answer moves to the next tab. Go back to see the mark.
      dialog.handleInput(KEYS.left);
      expect(rowOf(dialog.render(width), "● 2  Embedded key-value store")).toBeGreaterThan(0);
    });
  }

  it("clicking Next and a review button reaches the result", () => {
    const { dialog, result } = openDialog();
    let lines = dialog.render(SIDE_BY_SIDE);
    click(dialog, 6, rowOf(lines, "1  SQLite on disk"), SIDE_BY_SIDE);
    lines = dialog.render(SIDE_BY_SIDE);
    click(dialog, 6, rowOf(lines, "Next"), SIDE_BY_SIDE);
    lines = dialog.render(SIDE_BY_SIDE);
    expect(result()).toBeUndefined();
    click(dialog, 6, rowOf(lines, "Submit answers"), SIDE_BY_SIDE);
    expect(result()?.cancelled).toBe(false);
    expect(result()?.answers[0]?.selected).toStrictEqual(["SQLite on disk"]);
  });
});
