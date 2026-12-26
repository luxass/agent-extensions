import { visibleWidth } from "@earendil-works/pi-tui";
import { afterAll, describe, expect, it, vi } from "vitest";

import { KEYS, openDialog, sampleSession } from "./fixtures.ts";

// Clock columns show local time. Pin the zone so snapshots match on every machine.
vi.stubEnv("TZ", "UTC");
afterAll(() => {
  vi.unstubAllEnvs();
});

/**
 * The dialog's rendered lines after a sequence of keys. Snapshots of these lock in the exact
 * output, styling included, so changes to how the dialog builds its screens cannot change what
 * it shows. For intentional changes, run `pnpm test dialog-render.test.ts --update` in this package.
 */
function renderAfter(keys: readonly string[], width: number, rows = 40): string[] {
  const session = sampleSession();
  const { dialog } = openDialog({ session, rows });
  let lines = dialog.render(width);
  for (const key of keys) {
    dialog.handleInput(key);
    lines = dialog.render(width);
  }
  for (const line of lines) {
    expect(visibleWidth(line), `line is not ${width} wide: ${JSON.stringify(line)}`).toBe(width);
  }
  // The record detail shows a time in the machine's locale. Replace it with a fixed marker.
  const localTimes = new Set(
    session.entries.map((entry) => new Date(entry.timestamp).toLocaleString()),
  );
  return lines.map((line) => {
    let normalized = line;
    for (const time of localTimes) {
      if (normalized.includes(time)) normalized = normalized.replace(time, "<local time>");
    }
    return normalized;
  });
}

const STATES: [name: string, keys: string[]][] = [
  ["overview", []],
  ["overview scrolled", [KEYS.down, KEYS.down, KEYS.down]],
  ["models", ["2"]],
  ["models by requests", ["2", "s", KEYS.down]],
  ["turns", ["3", KEYS.down, KEYS.down]],
  ["turns in order", ["3", "s", KEYS.end]],
  ["turn detail", ["3", KEYS.down, KEYS.enter]],
  ["turn detail scrolled", ["3", KEYS.enter, KEYS.pageDown]],
  ["tools", ["4", KEYS.down]],
  ["tools by calls", ["4", "s"]],
  ["requests", ["5"]],
  ["requests paged", ["5", KEYS.pageDown, KEYS.down]],
  ["requests at the end", ["5", KEYS.end]],
  ["requests by cost", ["5", "s", KEYS.down, KEYS.down]],
  ["request detail", ["5", KEYS.down, KEYS.down, KEYS.down, KEYS.enter]],
  ["request detail closed", ["5", KEYS.down, KEYS.enter, KEYS.escape, KEYS.down]],
  ["current branch overview", ["b"]],
  ["current branch requests", ["b", "5", KEYS.pageDown]],
  ["previous tab", ["5", KEYS.left, KEYS.left]],
];

describe("cost dialog output", () => {
  for (const [name, keys] of STATES) {
    it(`renders ${name}`, () => {
      expect(renderAfter(keys, 100)).toMatchSnapshot();
    });
  }

  it("renders a narrow dialog", () => {
    expect({
      overview: renderAfter([], 60, 24),
      turns: renderAfter(["3", KEYS.down], 60, 24),
      requests: renderAfter(["5", KEYS.pageDown], 60, 24),
    }).toMatchSnapshot();
  });
});
