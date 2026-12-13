import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutChart, renderChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";
import { subplots } from "../src/vendor/mpl/index.js";

function heatmap(values: number[][]): Panel {
  return { marks: [{ type: "heatmap", values }] };
}

const heatmaps = [
  {
    panel: heatmap([
      [0, 0],
      [0, 0],
    ]),
    limits: [-0.1, 0.1],
  },
  { panel: heatmap([[3]]), limits: [2.7, 3.3] },
  { panel: heatmap([[-7, -7]]), limits: [-7.7, -6.3] },
  { panel: heatmap([[2, 3, 4]]), limits: [2, 4] },
];

test("heatmaps and their colorbars share limits that expand only for solid values", () => {
  for (const { panel, limits } of heatmaps) {
    const figure = layoutChart(parseChart(panel));
    const svg = figure.toSVG();
    assert.match(svg, /<image\b/);
    assert.doesNotMatch(svg, /\b(?:NaN|Infinity)\b/);

    const image = figure.axes[0]?.artists.find((artist) => artist.kind === "image");
    assert.ok(image);
    assert.deepEqual([image.vmin, image.vmax], limits);
    assert.deepEqual(figure.meta[1]?.y.lim, limits);
  }
});

test("a uniform image keeps a supplied lower color limit", () => {
  const [figure, ax] = subplots();
  const image = ax.imshow([[3, 3]], { vmin: 0 });
  figure.colorbar(image);
  figure.toSVG();
  assert.deepEqual([image.vmin, image.vmax], [0, 3]);
  assert.deepEqual(figure.meta[1]?.y.lim, [0, 3]);
});

test("adding a colorbar remaps uniform scatter faces and matching edges without changing opacity", () => {
  const [figure, ax] = subplots();
  const points = ax.scatter([0, 1, 2], [1, 2, 1], { c: [3, 3, 3], alpha: 0.6 });
  const first = { kind: "solid", color: { hex: "#440154", alpha: 0.6 } };
  const middle = { kind: "solid", color: { hex: "#21918c", alpha: 0.6 } };
  assert.deepEqual(points.collection.faces[0], first);

  figure.colorbar(points);
  figure.toSVG();
  assert.deepEqual(figure.meta[1]?.y.lim, [2.7, 3.3]);
  assert.deepEqual(points.collection.faces[0], middle);
  assert.deepEqual(points.collection.edges[0], middle);
});

test("a dashboard with solid and varying heatmaps renders to PNG", () => {
  const panels = heatmaps.map(({ panel }) => panel);
  const png = renderChart(parseChart({ panels }));
  assert.equal(Buffer.from(png.subarray(0, 8)).toString("hex"), "89504e470d0a1a0a");
});
