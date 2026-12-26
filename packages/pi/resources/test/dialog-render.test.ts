import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { KEYS, openDialog } from "./fixtures.ts";

/**
 * The dialog's rendered lines after a sequence of keys. Snapshots of these lock in the exact
 * output, styling included, so changes to how the dialog builds its screens cannot change what
 * it shows. For intentional changes, run `pnpm test dialog-render.test.ts --update` in this package.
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

const STATES: [name: string, keys: string[]][] = [
  ["tools", []],
  ["tools scrolled", [KEYS.down, KEYS.down, KEYS.down]],
  ["tools at the end", [KEYS.end]],
  ["tools expanded", ["e"]],
  ["tools expanded and paged", ["e", KEYS.pageDown, KEYS.down]],
  ["tools collapsed again", ["e", KEYS.pageDown, "e"]],
  ["context", ["2"]],
  ["skills", ["3"]],
  ["extensions", ["4"]],
  ["extensions expanded", ["4", "e"]],
  ["diagnostics", ["5"]],
  ["expanded tools after a round trip", ["e", KEYS.tab, KEYS.left, KEYS.down]],
];

describe("resources dialog output", () => {
  for (const [name, keys] of STATES) {
    it(`renders ${name}`, () => {
      expect(renderAfter(keys, 100)).toMatchSnapshot();
    });
  }

  it("renders a narrow dialog", () => {
    expect({
      tools: renderAfter([KEYS.down], 40, 24),
      expanded: renderAfter(["e", KEYS.pageDown], 40, 24),
      skills: renderAfter(["3"], 40, 24),
    }).toMatchSnapshot();
  });
});
