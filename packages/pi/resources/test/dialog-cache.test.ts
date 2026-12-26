import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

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

  it("scrolling restyles only the frame, however many tools there are", () => {
    for (const setup of [[], ["e"], ["e", KEYS.pageDown]]) {
      for (const keys of [[KEYS.down], [KEYS.pageDown, KEYS.up], [KEYS.end, KEYS.home]]) {
        const label = `setup ${setup.join(" ")}, keys ${keys.join(" ")}`;
        const large = callsFor(LARGE, setup, keys);
        expect(large, label).toBe(callsFor(SMALL, setup, keys));
        expect(large, `${label}: ${large} calls`).toBeLessThan(150 * keys.length);
      }
    }
  });

  it("returning to a tab or expansion state reuses its lines", () => {
    // Every state was shown once during setup, so going back styles only the frame.
    const setup = ["e", "e", "3"];
    for (const keys of [["1"], ["1", "e", "e"]]) {
      const large = callsFor(LARGE, setup, keys);
      expect(large, `keys ${keys.join(" ")}`).toBe(callsFor(SMALL, setup, keys));
      expect(large, `keys ${keys.join(" ")}: ${large} calls`).toBeLessThan(150 * keys.length);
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
    expect(dialog.render(70)).toStrictEqual(fresh(["e", "4"], 70));
    dialog.handleInput("e");
    expect(dialog.render(70)).toStrictEqual(fresh(["e", "4", "e"], 70));
    dialog.handleInput("1");
    expect(dialog.render(WIDTH)).toStrictEqual(fresh(["e", "4", "e", "1"], WIDTH));
    dialog.handleInput("e");
    expect(dialog.render(WIDTH)).toStrictEqual(fresh(["e", "4", "e", "1", "e"], WIDTH));
  });

  it("invalidate() restyles the lines with the current theme", () => {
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
    expect(lines).toContain("tool_1");
    expect(lines.includes("<dark:"), "a line kept the old theme").toBeFalsy();
  });
});
