import { visibleWidth } from "@earendil-works/pi-tui";
import { afterAll, describe, expect, it, vi } from "vitest";

import { analyze } from "../src/analysis.ts";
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
  ["overview", []],
  ["models", ["2"]],
  ["models by requests", ["2", "s", KEYS.down]],
  ["turns", ["3", KEYS.down, KEYS.down]],
  ["turns in order", ["3", "s", KEYS.end]],
  ["turn detail", ["3", KEYS.down, KEYS.enter]],
  ["tools", ["4", KEYS.down]],
  ["requests", ["5"]],
  ["requests paged", ["5", KEYS.pageDown, KEYS.down]],
  ["requests at the end", ["5", KEYS.end]],
  ["requests by cost", ["5", "s", KEYS.down, KEYS.down]],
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

  // Both screens fit in the tall snapshots. Use a nine-row body to check actual scrolling.
  it("renders overview scrolled", () => {
    const keys = [KEYS.down, KEYS.down, KEYS.down];
    expect(renderAfter(keys, 100)).toMatchSnapshot();
    const short = renderAfter(keys, 100, 18);
    expect(short.at(-1)).toContain("4–12 / 25");
    expect(short.at(-3)).toContain("Compaction summaries");
  });

  it("renders turn detail scrolled", () => {
    const keys = ["3", KEYS.enter, KEYS.pageDown];
    expect(renderAfter(keys, 100)).toMatchSnapshot();
    const short = renderAfter(keys, 100, 18);
    expect(short.at(-1)).toContain("10–18 / 19");
    expect(short.at(-3)).toContain("scout 4 (agent)");
  });

  it("renders tools by calls", () => {
    expect(renderAfter(["4", "s"], 100)).toMatchSnapshot();

    // All three tools tie in the snapshot. Give the cheapest tool one extra call.
    const { entries, branchIds } = sampleSession();
    const analysis = analyze(entries, branchIds);
    analysis.tools.find((tool) => tool.name === "read")!.calls += 1;
    const { dialog } = openDialog({ analysis });
    dialog.handleInput("4");
    expect(dialog.render(100)[4]).toContain("bash");
    dialog.handleInput("s");
    expect(dialog.render(100)[4]).toContain("read");
  });

  it("renders request detail", () => {
    const lines = renderAfter(["5", KEYS.down, KEYS.down, KEYS.down, KEYS.enter], 100);
    // Normalize only the failed request's localized time, not any other session entry's.
    const time = new Date("2026-12-01T09:04:47Z").toLocaleString();
    expect(lines.map((line) => line.replace(time, "<local time>"))).toMatchSnapshot();
  });

  it("renders request detail closed", () => {
    const { dialog, closed } = openDialog();
    dialog.handleInput("5");
    dialog.render(100);
    dialog.handleInput(KEYS.down);
    dialog.handleInput(KEYS.enter);
    expect(dialog.render(100).join("\n")).toContain("Stop reason");
    dialog.handleInput(KEYS.escape);
    expect(closed()).toBe(false);
    dialog.render(100);
    dialog.handleInput(KEYS.down);
    const lines = dialog.render(100);
    for (const line of lines) expect(visibleWidth(line)).toBe(100);
    expect(lines).toMatchSnapshot();
  });

  it("renders a narrow dialog", () => {
    expect({
      overview: renderAfter([], 60, 24),
      turns: renderAfter(["3", KEYS.down], 60, 24),
      requests: renderAfter(["5", KEYS.pageDown], 60, 24),
    }).toMatchSnapshot();
  });
});
