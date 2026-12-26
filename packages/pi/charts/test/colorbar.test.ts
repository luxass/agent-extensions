import { expect, it } from "vitest";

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

it("heatmaps and their colorbars share limits that expand only for solid values", () => {
  for (const { panel, limits } of heatmaps) {
    const figure = layoutChart(parseChart(panel));
    const svg = figure.toSVG();
    expect(svg).toMatch(/<image\b/);
    expect(svg).not.toMatch(/\b(?:NaN|Infinity)\b/);

    const image = figure.axes[0]?.artists.find((artist) => artist.kind === "image");
    if (!image) expect.fail("Missing image");
    expect([image.vmin, image.vmax]).toStrictEqual(limits);
    expect(figure.meta[1]?.y.lim).toStrictEqual(limits);
  }
});

it("a uniform image keeps a supplied lower color limit", () => {
  const [figure, ax] = subplots();
  const image = ax.imshow([[3, 3]], { vmin: 0 });
  figure.colorbar(image);
  figure.toSVG();
  expect([image.vmin, image.vmax]).toStrictEqual([0, 3]);
  expect(figure.meta[1]?.y.lim).toStrictEqual([0, 3]);
});

it("adding a colorbar remaps uniform scatter faces and matching edges without changing opacity", () => {
  const [figure, ax] = subplots();
  const points = ax.scatter([0, 1, 2], [1, 2, 1], { c: [3, 3, 3], alpha: 0.6 });
  const first = { kind: "solid", color: { hex: "#440154", alpha: 0.6 } };
  const middle = { kind: "solid", color: { hex: "#21918c", alpha: 0.6 } };
  expect(points.collection.faces[0]).toStrictEqual(first);

  figure.colorbar(points);
  figure.toSVG();
  expect(figure.meta[1]?.y.lim).toStrictEqual([2.7, 3.3]);
  expect(points.collection.faces[0]).toStrictEqual(middle);
  expect(points.collection.edges[0]).toStrictEqual(middle);
});

it("a dashboard with solid and varying heatmaps renders to PNG", () => {
  const panels = heatmaps.map(({ panel }) => panel);
  const png = renderChart(parseChart({ panels }));
  expect(Buffer.from(png.subarray(0, 8)).toString("hex")).toBe("89504e470d0a1a0a");
});
