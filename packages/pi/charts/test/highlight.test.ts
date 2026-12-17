import assert from "node:assert/strict";
import { test } from "node:test";

import { highlightChart } from "../src/highlight.ts";
import { layoutChart } from "../src/render.ts";
import type { Panel } from "../src/spec.ts";
import type { Scene } from "../src/vendor/mpl/core/types.js";
import { renderRGBA, tracer } from "../src/vendor/mpl/index.js";

function barCenters(scene: Scene) {
  return scene.nodes.flatMap((group) => {
    if (group.kind !== "group" || !group.tag.endsWith("/bar")) return [];
    return group.nodes.flatMap((node) => {
      if (node.kind !== "rect") return [];
      return [{ x: Math.floor(node.x + node.w / 2), y: Math.floor(node.y + node.h / 2) }];
    });
  });
}

function sampleBars(scene: Scene) {
  const { w, px } = renderRGBA(scene, tracer);
  return barCenters(scene).map(({ x, y }) => {
    const offset = (y * w + x) * 4;
    return px.slice(offset, offset + 3);
  });
}

test("the selected bar keeps its color while the other bars dim, including signed stacks", () => {
  for (const horizontal of [false, true]) {
    for (const barMode of ["group", "stack"] as const) {
      const panel: Panel = {
        horizontal,
        barMode,
        x: ["Reader", "Parser"],
        yAxis: { format: "duration" },
        marks: [
          { type: "bar", y: [-3, 5], opacity: 0.6 },
          { type: "bar", y: [-4, 6] },
        ],
      };
      const normal = sampleBars(layoutChart(panel).toScene());
      const focus = highlightChart(panel);
      assert.equal(normal.length, 4);
      for (const selection of [1, 2]) {
        const mark = Math.floor(selection / 2);
        const i = selection % 2;
        const scene = focus(0, mark, i);
        for (const [j, rgb] of sampleBars(scene).entries()) {
          if (j === selection) assert.deepEqual(rgb, normal[j]);
          else assert.notDeepEqual(rgb, normal[j]);
        }
      }
    }
  }
});

test("a missing observation has a guide, never a marker at zero", () => {
  const select = highlightChart({
    marks: [{ type: "line", y: [1, null, 2] }],
  });
  assert.equal(select(0, 0, 0).nodes.at(-1)?.kind, "markers");
  assert.equal(select(0, 0, 1).nodes.at(-1)?.kind, "rect");
  assert.equal(select(0, 0, 2).nodes.at(-1)?.kind, "markers");
});

test("zero bars keep their original position, including in horizontal plots", () => {
  for (const horizontal of [false, true]) {
    const select = highlightChart({ horizontal, marks: [{ type: "bar", y: [2, 0, 3] }] });
    const zero = select(0, 0, 1).nodes.at(-1);
    const next = select(0, 0, 2).nodes.at(-1);
    assert.ok(zero?.kind === "rect" && next?.kind === "rect");
    assert.equal(horizontal ? zero.w : zero.h, 0);
    assert.ok(next.w > 0 && next.h > 0);
  }
});

test("highlighting other marks never changes the chart or accumulates overlays", () => {
  const panels: Panel[] = [
    { marks: [{ type: "pie", values: [1, 3], labels: ["A", "B"], innerRadius: 0.6 }] },
    {
      marks: [
        {
          type: "heatmap",
          values: [
            [1, 2],
            [3, 4],
          ],
        },
      ],
    },
    { marks: [{ type: "histogram", x: [1, 2, 2, 3], bins: 2 }] },
    {
      marks: [
        { type: "area", y: [1, 3] },
        { type: "point", y: [3, 4] },
        { type: "text", x: 1, y: 1, text: "Note" },
        { type: "rule", y: 2 },
      ],
    },
  ];
  const original = structuredClone(panels);
  const select = highlightChart({ panels });
  const first = select(0, 0, 0);
  assert.notDeepEqual(first.nodes.at(-1), select(0, 0, 1).nodes.at(-1));
  assert.notDeepEqual(select(1, 0, 0).nodes.at(-1), select(1, 0, 3).nodes.at(-1));
  assert.deepEqual(select(2, 0, 1).nodes.at(-1), select(2, 0, 2).nodes.at(-1));
  for (const m of [0, 1, 2]) assert.equal(select(3, m, 0).nodes.at(-1)?.kind, "markers");
  assert.equal(select(3, 3, 0).nodes.at(-1)?.kind, "rect");
  assert.deepEqual(select(0, 0, 0), first);
  assert.deepEqual(panels, original);
});
