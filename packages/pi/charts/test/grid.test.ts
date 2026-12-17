import assert from "node:assert/strict";
import { test } from "node:test";

import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";

import { createComponent } from "../src/component.ts";
import { createGrid } from "../src/grid.ts";
import type { Panel } from "../src/spec.ts";

const spec: Panel = { title: "Builds", marks: [{ type: "bar", y: [1, 3, 2] }] };

test("a responsive grid draws a single image and routes focus without taking ownership", async (t) => {
  const saved = getCapabilities();
  t.after(() => setCapabilities(saved));
  setCapabilities({ ...saved, images: "kitty" });
  const redraw = t.mock.fn();
  const first = await createComponent(spec, { requestRender: redraw });
  const second = await createComponent({ ...spec, title: "Tests" });
  const grid = createGrid({ columns: 2, children: [first, second] });
  const image = grid.render(96, 14);
  assert.equal(image.filter((line) => line.includes("\x1b_G")).length, 1);
  assert.ok(image.length <= 14);
  assert.equal(grid.render(96, 14), image);
  assert.equal(grid.handleInput("\x1b[C"), false);
  assert.equal(grid.handleInput("\r"), true);
  const focused = grid.render(96, 14);
  assert.notDeepEqual(focused, image);
  assert.equal(grid.handleInput("\x1b[C"), true);
  assert.notDeepEqual(grid.render(96, 14), focused);
  assert.equal(redraw.mock.callCount(), 2);
  assert.equal(grid.handleInput("\x1b"), true);
  const narrow = grid.render(42, 22);
  assert.ok(narrow.length > 0 && narrow.length <= 22);
  grid.invalidate();
  assert.notEqual(grid.render(42, 22), narrow);
  grid.dispose();
  assert.deepEqual(grid.render(42, 22), []);
  assert.ok(first.render(42, 12).length);
  first.dispose();
  second.dispose();
});

test("reject nested grids, invalid dimensions and missing or disposed children", async () => {
  const child = await createComponent(spec);
  const options = { columns: 1, children: [child] };
  const grid = createGrid(options);
  assert.throws(() => createGrid({ ...options, children: [grid] }), /single-chart/);
  assert.throws(() => createGrid({ ...options, columns: 0 }), /columns/);
  assert.throws(() => createGrid({ ...options, gap: NaN }), /gap/);
  assert.throws(() => createGrid({ ...options, children: [] }), /charts/);
  child.dispose();
  assert.throws(() => createGrid(options), /single-chart/);
  assert.equal(grid.handleInput("\r"), false);
  assert.deepEqual(grid.render(90, 14), []);
  grid.dispose();
});

test("aborting any child retires the entire composition", async () => {
  const controller = new AbortController();
  const children = [
    await createComponent(spec),
    await createComponent(spec, { signal: controller.signal }),
  ];
  const grid = createGrid({ columns: 2, children });
  controller.abort();
  assert.equal(grid.handleInput("\r"), false);
  assert.deepEqual(grid.render(90, 14), []);
  grid.dispose();
  for (const child of children) child.dispose();
});
