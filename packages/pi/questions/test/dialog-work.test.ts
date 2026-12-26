import { Markdown, MouseRegion } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { KEYS, openDialog } from "./fixtures.ts";

const SIDE_BY_SIDE = 120;
const STACKED = 80;

describe("question dialog rendering work", () => {
  // Every choice row is a MouseRegion, and previews are Markdown, so these count their renders.
  let buttonRenders: MockInstance;
  let previewRenders: MockInstance;
  beforeEach(() => {
    buttonRenders = vi.spyOn(MouseRegion.prototype, "render");
    previewRenders = vi.spyOn(Markdown.prototype, "render");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Only the first frame after a key has to follow the selection. Measure it too. */
  function rendersPerFrame(keys: readonly string[], width: number, rows = 40) {
    const { dialog } = openDialog({ rows });
    for (const key of keys) {
      dialog.render(width);
      dialog.handleInput(key);
    }
    function measure() {
      buttonRenders.mockClear();
      previewRenders.mockClear();
      dialog.render(width);
      return {
        buttons: buttonRenders.mock.calls.length,
        previews: previewRenders.mock.calls.length,
      };
    }
    return { first: measure(), redraw: measure() };
  }

  // The first question has three options, then `Type something.` and Next: five buttons.
  // The third option and the Next row have no preview.
  const cases: [name: string, keys: string[], width: number, rows: number, previews: number][] = [
    ["a preview beside the choices", [], SIDE_BY_SIDE, 40, 1],
    ["a preview beside the choices, scrolled", [KEYS.down], SIDE_BY_SIDE, 16, 1],
    ["a preview below the choices", [KEYS.down], STACKED, 40, 1],
    ["an option without a preview", [KEYS.down, KEYS.down], SIDE_BY_SIDE, 40, 0],
    ["the Next row", [KEYS.up], SIDE_BY_SIDE, 16, 0],
  ];
  for (const [name, keys, width, rows, previews] of cases) {
    it(`renders each button and the preview once per frame with ${name}`, () => {
      const expected = { buttons: 5, previews };
      expect(rendersPerFrame(keys, width, rows)).toStrictEqual({
        first: expected,
        redraw: expected,
      });
    });
  }

  it("renders each review button once per frame", () => {
    const counts = rendersPerFrame(["1", KEYS.tab, KEYS.down], SIDE_BY_SIDE, 16);
    const expected = { buttons: 2, previews: 0 };
    expect(counts).toStrictEqual({ first: expected, redraw: expected });
  });
});
