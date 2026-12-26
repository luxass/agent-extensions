import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";

import { createComponent } from "../src/component.ts";
import { createGrid } from "../src/grid.ts";
import type { Panel } from "../src/spec.ts";

const spec: Panel = { title: "Builds", marks: [{ type: "bar", y: [1, 3, 2] }] };

it("a responsive grid draws a single image and routes focus without taking ownership", async (t) => {
  const saved = getCapabilities();
  t.onTestFinished(() => setCapabilities(saved));
  setCapabilities({ ...saved, images: "kitty" });
  const redraw = vi.fn();
  const first = await createComponent(spec, { requestRender: redraw });
  const second = await createComponent({ ...spec, title: "Tests" });
  const grid = createGrid({ columns: 2, children: [first, second] });
  const image = grid.render(96, 14);
  expect(image.filter((line) => line.includes("\x1b_G"))).toHaveLength(1);
  expect(image.length).toBeLessThanOrEqual(14);
  expect(grid.render(96, 14)).toBe(image);
  expect(grid.handleInput("\x1b[C")).toBe(false);
  expect(grid.handleInput("\r")).toBe(true);
  const focused = grid.render(96, 14);
  expect(focused).not.toStrictEqual(image);
  expect(grid.handleInput("\x1b[C")).toBe(true);
  expect(grid.render(96, 14)).not.toStrictEqual(focused);
  expect(redraw).toHaveBeenCalledTimes(2);
  expect(grid.handleInput("\x1b")).toBe(true);
  const narrow = grid.render(42, 22);
  expect(narrow.length > 0 && narrow.length <= 22).toBeTruthy();
  grid.invalidate();
  expect(grid.render(42, 22)).not.toBe(narrow);
  grid.dispose();
  expect(grid.render(42, 22)).toStrictEqual([]);
  expect(first.render(42, 12).length).toBeTruthy();
  first.dispose();
  second.dispose();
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
  controller.abort();
  expect(grid.handleInput("\r")).toBe(false);
  expect(grid.render(90, 14)).toStrictEqual([]);
  grid.dispose();
  for (const child of children) child.dispose();
});
