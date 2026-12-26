import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import { KEYS, openDialog, sampleResources } from "./fixtures.ts";

const WIDTH = 100;

/**
 * Measure each key separately against a redraw of the same view. Leave setup out of the count.
 */
function callsFor(toolCount: number, setup: readonly string[], keys: readonly string[]) {
  const counter = countingTheme();
  const { dialog } = openDialog({ resources: sampleResources(toolCount), theme: counter.theme });
  let lines = dialog.render(WIDTH);
  for (const key of setup) {
    dialog.handleInput(key);
    lines = dialog.render(WIDTH);
  }
  return keys.map((key) => {
    const footer = lines.at(-1);
    const before = counter.calls();
    dialog.handleInput(key);
    lines = dialog.render(WIDTH);
    const calls = counter.calls() - before;
    const redraw = counter.measure(() => dialog.render(WIDTH));
    return { key, calls, redraw, moved: lines.at(-1) !== footer };
  });
}

describe("resources dialog rendering work", () => {
  // Styling every tool takes at least three calls each, so 150 tools take over 450.
  const SMALL = 30;
  const LARGE = 150;

  it("scrolling restyles only the frame, however many tools there are", () => {
    const keys = [KEYS.down, KEYS.pageDown, KEYS.up, KEYS.end, KEYS.home];
    for (const setup of [[], ["e"]]) {
      const large = callsFor(LARGE, setup, keys);
      expect(large).toStrictEqual(callsFor(SMALL, setup, keys));
      for (const { key, calls, redraw, moved } of large) {
        expect(moved, `scroll ${JSON.stringify(key)}`).toBe(true);
        expect(calls, `scroll ${JSON.stringify(key)}`).toBe(redraw);
        expect(calls).toBeLessThan(150);
      }
    }
  });

  it("returning to a tab or expansion state reuses its lines", () => {
    // Every state was shown once during setup, so going back styles only the frame.
    const setup = ["e", "e", "3"];
    const keys = ["1", "e", "e"];
    const large = callsFor(LARGE, setup, keys);
    expect(large).toStrictEqual(callsFor(SMALL, setup, keys));
    for (const { key, calls, redraw, moved } of large) {
      expect(moved, `return with ${key}`).toBe(true);
      expect(calls, `return with ${key}`).toBe(redraw);
      expect(calls).toBeLessThan(150);
    }
  });

  it("rebuilds lines when the tab, expansion, or width changes", () => {
    const resources = sampleResources(40);
    const { dialog } = openDialog({ resources });
    const fresh = (keys: readonly string[], width: number): string[] => {
      const reference = openDialog({ resources }).dialog;
      for (const key of keys) reference.handleInput(key);
      return reference.render(width);
    };

    dialog.render(WIDTH);
    dialog.handleInput("e");
    expect(dialog.render(WIDTH)).toStrictEqual(fresh(["e"], WIDTH));
    expect(dialog.render(70)).toStrictEqual(fresh(["e"], 70));
    dialog.handleInput("4");
    // A fresh tab must not inherit another tab's expansion state.
    expect(dialog.render(70)).toStrictEqual(fresh(["4"], 70));
    dialog.handleInput("e");
    expect(dialog.render(70)).toStrictEqual(fresh(["4", "e"], 70));
    dialog.handleInput("1");
    expect(dialog.render(WIDTH)).toStrictEqual(fresh(["e"], WIDTH));
    dialog.handleInput("e");
    expect(dialog.render(WIDTH)).toStrictEqual(fresh([], WIDTH));
  });

  it("invalidate() restyles the lines with the current theme", () => {
    // Pi calls invalidate() after a theme change. This theme reads its colors at call time.
    let palette = "dark";
    const theme = {
      fg: (color: ThemeColor, text: string) => `<${palette}:${color}>${text}</>`,
      bold: (text: string) => `<b>${text}</b>`,
    } as unknown as Theme;
    const { dialog } = openDialog({ theme });
    expect(dialog.render(WIDTH).join("\n")).toContain("<dark:text>tool_1</>");
    palette = "light";
    dialog.invalidate();
    const lines = dialog.render(WIDTH).join("\n");
    expect(lines).toContain("<light:text>tool_1</>");
    expect(lines).not.toContain("<dark:");
  });
});
