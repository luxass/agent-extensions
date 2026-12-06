import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";

import { countingTheme, KEYS, openDialog, sampleResources } from "./fixtures.ts";

const WIDTH = 100;

/** Styling calls made while running `step`. The fake theme counts them. */
function countCalls(counter: ReturnType<typeof countingTheme>, step: () => void): number {
  counter.reset();
  step();
  return counter.calls();
}

/**
 * Styling calls for pressing `keys` on a dialog with `toolCount` tools, rendering after each
 * key. The dialog first renders and presses `setup`, which the count leaves out.
 */
function callsFor(toolCount: number, setup: readonly string[], keys: readonly string[]): number {
  const counter = countingTheme();
  const { dialog } = openDialog({ resources: sampleResources(toolCount), theme: counter.theme });
  dialog.render(WIDTH);
  for (const key of setup) {
    dialog.handleInput(key);
    dialog.render(WIDTH);
  }
  return countCalls(counter, () => {
    for (const key of keys) {
      dialog.handleInput(key);
      dialog.render(WIDTH);
    }
  });
}

describe("resources dialog rendering work", () => {
  // Styling every tool takes at least three calls each, so 150 tools take over 450.
  const SMALL = 30;
  const LARGE = 150;

  test("scrolling restyles only the frame, however many tools there are", () => {
    for (const setup of [[], ["e"], ["e", KEYS.pageDown]]) {
      for (const keys of [[KEYS.down], [KEYS.pageDown, KEYS.up], [KEYS.end, KEYS.home]]) {
        const label = `setup ${setup.join(" ")}, keys ${keys.join(" ")}`;
        const large = callsFor(LARGE, setup, keys);
        assert.equal(large, callsFor(SMALL, setup, keys), label);
        assert.ok(large < 150 * keys.length, `${label}: ${large} calls`);
      }
    }
  });

  test("returning to a tab or expansion state reuses its lines", () => {
    // Every state was shown once during setup, so going back styles only the frame.
    const setup = ["e", "e", "3"];
    for (const keys of [["1"], ["1", "e", "e"]]) {
      const large = callsFor(LARGE, setup, keys);
      assert.equal(large, callsFor(SMALL, setup, keys), `keys ${keys.join(" ")}`);
      assert.ok(large < 150 * keys.length, `keys ${keys.join(" ")}: ${large} calls`);
    }
  });

  test("rebuilds lines when the tab, expansion, or width changes", () => {
    const resources = sampleResources(40);
    const { dialog } = openDialog({ resources });
    const fresh = (keys: readonly string[], width: number): string[] => {
      const reference = openDialog({ resources }).dialog;
      for (const key of keys) reference.handleInput(key);
      return reference.render(width);
    };

    dialog.render(WIDTH);
    dialog.handleInput("e");
    assert.deepEqual(dialog.render(WIDTH), fresh(["e"], WIDTH));
    assert.deepEqual(dialog.render(70), fresh(["e"], 70));
    dialog.handleInput("4");
    assert.deepEqual(dialog.render(70), fresh(["e", "4"], 70));
    dialog.handleInput("e");
    assert.deepEqual(dialog.render(70), fresh(["e", "4", "e"], 70));
    dialog.handleInput("1");
    assert.deepEqual(dialog.render(WIDTH), fresh(["e", "4", "e", "1"], WIDTH));
    dialog.handleInput("e");
    assert.deepEqual(dialog.render(WIDTH), fresh(["e", "4", "e", "1", "e"], WIDTH));
  });

  test("invalidate() restyles the lines with the current theme", () => {
    // Pi calls invalidate() after a theme change. This theme reads its colors at call time.
    let palette = "dark";
    const theme = {
      fg: (color: ThemeColor, text: string) => `<${palette}:${color}>${text}</>`,
      bold: (text: string) => `<b>${text}</b>`,
    } as unknown as Theme;
    const { dialog } = openDialog({ theme });
    dialog.render(WIDTH);
    palette = "light";
    dialog.invalidate();
    const lines = dialog.render(WIDTH).join("\n");
    assert.ok(lines.includes("tool_1"));
    assert.ok(!lines.includes("<dark:"), "a line kept the old theme");
  });
});
