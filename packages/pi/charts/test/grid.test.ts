import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { beforeEach, expect, it, vi } from "vitest";

import { createComponent } from "../src/component.ts";
import { createGrid } from "../src/grid.ts";
import type { Panel } from "../src/spec.ts";

const spec: Panel = { title: "Builds", marks: [{ type: "bar", y: [1, 3, 2] }] };

beforeEach(() => {
  const saved = getCapabilities();
  // iTerm2 has one escape sequence per image, without Kitty's chunking or random image IDs.
  setCapabilities({ ...saved, images: "iterm2" });
  return () => setCapabilities(saved);
});

it("a responsive grid draws a single image and routes focus without taking ownership", async () => {
  const redraw = vi.fn();
  const theme = { appearance: "dark", colors: {} };
  const first = await createComponent(spec, { requestRender: redraw, theme: theme as Theme });
  const second = await createComponent({ ...spec, title: "Tests" });
  const third = await createComponent({ ...spec, title: "Deploys" });
  const grid = createGrid({ columns: 2, children: [first, second, third] });
  const image = grid.render(96, 14);
  expect(image.join("").match(/1337;File=/g)).toHaveLength(1);
  expect(image.length).toBeLessThanOrEqual(14);
  expect(grid.handleInput("\x1b[C")).toBe(false);
  expect(grid.handleInput("\r")).toBe(true);
  const focused = grid.render(96, 14);
  expect(focused).not.toStrictEqual(image);
  expect(grid.handleInput("\x1b[C")).toBe(true);
  expect(grid.render(96, 14)).not.toStrictEqual(focused);
  expect(redraw).toHaveBeenCalledTimes(2);
  const narrow = grid.render(42, 22);
  expect(narrow.length > 0 && narrow.length <= 22).toBeTruthy();
  // In one column, down from Builds returns to Tests, not Deploys.
  expect(grid.handleInput("\x1b[D")).toBe(true);
  expect(grid.render(42, 22)).not.toStrictEqual(narrow);
  expect(grid.handleInput("\x1b[B")).toBe(true);
  expect(grid.render(42, 22)).toStrictEqual(narrow);
  theme.appearance = "light";
  grid.invalidate();
  expect(grid.render(42, 22)).not.toStrictEqual(narrow);
  expect(grid.handleInput("\x1b")).toBe(true);
  grid.dispose();
  expect(grid.render(42, 22)).toStrictEqual([]);
  expect(first.render(42, 12).length).toBeTruthy();
  first.dispose();
  second.dispose();
  third.dispose();
});

it("reject nested grids, invalid dimensions and missing or disposed children", async () => {
  const child = await createComponent(spec);
  const options = { columns: 1, children: [child] };
  const grid = createGrid(options);
  expect(() => createGrid({ ...options, children: [grid] })).toThrow(/single-chart/);
  expect(() => createGrid({ ...options, columns: 0 })).toThrow(/columns/);
  expect(() => createGrid({ ...options, gap: NaN })).toThrow(/gap/);
  expect(() => createGrid({ ...options, children: [] })).toThrow(/charts/);
  child.dispose();
  expect(() => createGrid(options)).toThrow(/single-chart/);
  expect(grid.handleInput("\r")).toBe(false);
  expect(grid.render(90, 14)).toStrictEqual([]);
  grid.dispose();
});

it("aborting any child retires the entire composition", async () => {
  const controller = new AbortController();
  const children = [
    await createComponent(spec),
    await createComponent(spec, { signal: controller.signal }),
  ];
  const grid = createGrid({ columns: 2, children });
  expect(grid.render(90, 14).join("")).toContain("1337;File=");
  controller.abort();
  expect(grid.handleInput("\r")).toBe(false);
  expect(grid.render(90, 14)).toStrictEqual([]);
  grid.dispose();
  for (const child of children) child.dispose();
});
