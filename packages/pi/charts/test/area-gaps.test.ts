import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutChart } from "../src/render.ts";
import { parseChart } from "../src/spec.ts";
import { subplots } from "../src/vendor/mpl/index.js";

test("a missing area sample leaves both adjacent intervals unfilled", () => {
  const figure = layoutChart(
    parseChart({ x: [0, 1, 2, 3, 4], marks: [{ type: "area", y: [5, 5, null, 5, 5] }] }),
  );
  const fill = figure.axes[0]?.artists.find((artist) => artist.kind === "fill");
  assert.ok(fill);
  assert.deepEqual(
    fill.polygons.map(({ x, y }) => [
      Math.min(...x),
      Math.max(...x),
      Math.min(...y),
      Math.max(...y),
    ]),
    [
      [0, 1, 0, 5],
      [3, 4, 0, 5],
    ],
  );
  assert.doesNotMatch(figure.toSVG(), /NaN|Infinity/);
});

test("an infinite x at an interpolated crossing starts a new subpath", () => {
  const [figure, ax] = subplots();
  ax.fill_between([0, 1, Infinity, 3, 4], [2, 2, -2, 2, 2], 0, {
    interpolate: true,
    facecolor: "#dd2211",
  });
  const svg = figure.toSVG();
  assert.doesNotMatch(svg, /NaN|Infinity/);
  const path = /<path d="([^"]+)" fill="#dd2211"/.exec(svg);
  assert.equal(path?.[1]?.match(/M/g)?.length, 2);
});

test("fill_betweenx interpolates at a where crossing but stops steps at nonfinite samples", () => {
  const [, ax] = subplots();
  const fill = ax.fill_betweenx(
    [0, 1, 2, 3, 4, 5, Infinity],
    [-2, 2, 2, 2, 2, 2, 2],
    [0, 0, 0, -Infinity, 0, 0, 0],
    { where: [false, true, true, true, true, true, true], step: "mid", interpolate: true },
  );
  assert.deepEqual([...fill.t], [1, 2, 4, 5]);
  assert.deepEqual(
    fill.polygons.map(({ y }) => [...new Set(y)]),
    [
      [0.5, 1, 1.5, 2],
      [4, 4.5, 5],
    ],
  );
  assert.ok(fill.polygons.every(({ x }) => x.every(Number.isFinite)));
});
