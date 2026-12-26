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

  /** Button and preview renders for one frame after `keys`, rendered at `width`. */
  function rendersPerFrame(keys: readonly string[], width: number, rows = 40) {
    const { dialog } = openDialog({ rows });
    dialog.render(width);
    for (const key of keys) {
      dialog.handleInput(key);
      dialog.render(width);
    }
    buttonRenders.mockClear();
    previewRenders.mockClear();
    dialog.render(width);
    return {
      buttons: buttonRenders.mock.calls.length,
      previews: previewRenders.mock.calls.length,
    };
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
      const counts = rendersPerFrame(keys, width, rows);
      expect(counts.buttons).toBe(5);
      expect(counts.previews).toBe(previews);
    });
  }

  it("renders each review button once per frame", () => {
    const counts = rendersPerFrame(["1", KEYS.tab, KEYS.down], SIDE_BY_SIDE, 16);
    expect(counts.buttons).toBe(2);
  });
});
