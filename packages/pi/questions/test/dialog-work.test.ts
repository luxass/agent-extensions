import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { Markdown, MouseRegion } from "@earendil-works/pi-tui";

import { KEYS, openDialog } from "./fixtures.ts";

const SIDE_BY_SIDE = 120;
const STACKED = 80;

describe("question dialog rendering work", () => {
  // Every choice row is a MouseRegion, and previews are Markdown, so these count their renders.
  let buttonRenders: ReturnType<typeof mock.method>;
  let previewRenders: ReturnType<typeof mock.method>;
  beforeEach(() => {
    buttonRenders = mock.method(MouseRegion.prototype, "render");
    previewRenders = mock.method(Markdown.prototype, "render");
  });
  afterEach(() => mock.restoreAll());

  /** Button and preview renders for one frame after `keys`, rendered at `width`. */
  function rendersPerFrame(keys: readonly string[], width: number, rows = 40) {
    const { dialog } = openDialog({ rows });
    dialog.render(width);
    for (const key of keys) {
      dialog.handleInput(key);
      dialog.render(width);
    }
    buttonRenders.mock.resetCalls();
    previewRenders.mock.resetCalls();
    dialog.render(width);
    return {
      buttons: buttonRenders.mock.callCount(),
      previews: previewRenders.mock.callCount(),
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
    test(`renders each button and the preview once per frame with ${name}`, () => {
      const counts = rendersPerFrame(keys, width, rows);
      assert.equal(counts.buttons, 5);
      assert.equal(counts.previews, previews);
    });
  }

  test("renders each review button once per frame", () => {
    const counts = rendersPerFrame(["1", KEYS.tab, KEYS.down], SIDE_BY_SIDE, 16);
    assert.equal(counts.buttons, 2);
  });
});
