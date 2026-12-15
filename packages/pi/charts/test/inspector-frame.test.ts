import assert from "node:assert/strict";
import { test } from "node:test";

import { inspectMark } from "../src/inspector-data.ts";
import { inspectionScene } from "../src/inspector-frame.ts";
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
          { type: "bar", y: [-3, 5] },
          { type: "bar", y: [-4, 6] },
        ],
      };
      const normal = sampleBars(layoutChart(panel).toScene());
      const focus = inspectionScene(panel);
      assert.equal(normal.length, 4);
      for (const selection of [1, 2]) {
        const mark = Math.floor(selection / 2);
        const i = selection % 2;
        const scene = focus(0, mark, i, inspectMark(panel, mark).row(i));
        const label = scene.nodes.at(-1);
        assert.ok(label?.kind === "text");
        assert.equal(label.text, selection === 1 ? "Parser · 5 seconds" : "Reader · -4 seconds");
        for (const [j, rgb] of sampleBars(scene).entries()) {
          if (j === selection) assert.deepEqual(rgb, normal[j]);
          else assert.notDeepEqual(rgb, normal[j]);
        }
      }
    }
  }
});

test("a gap has a guide and a tooltip, never an invented point at zero", () => {
  const panel: Panel = {
    x: [1, 2, 3],
    xAxis: { format: "integer" },
    marks: [
      { type: "line", y: [1, null, 2] },
      { type: "rule", x: 2.5 },
    ],
  };
  const focus = inspectionScene(panel);
  const series = inspectMark(panel, 0);
  const sample = focus(0, 0, 0, series.row(0));
  const gap = focus(0, 0, 1, series.row(1));
  assert.ok(sample.nodes.some((n) => n.kind === "markers"));
  assert.ok(!gap.nodes.some((n) => n.kind === "markers"));
  assert.ok(gap.nodes.some((n) => n.kind === "text" && n.text === "2 · No data"));
  assert.equal(inspectMark(panel, 1).row(0).value, "2.5");
});

test("keyboard selection reaches each mark without changing the source chart", () => {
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
      ],
    },
  ];
  const original = structuredClone(panels);
  const focus = inspectionScene({ panels });
  for (const [p, panel] of panels.entries()) {
    for (const m of panel.marks.keys()) {
      const series = inspectMark(panel, m);
      const i = series.count - 1;
      const row = series.row(i);
      const scene = focus(p, m, i, row);
      const text = scene.nodes.at(-1);
      assert.ok(text?.kind === "text");
      assert.equal(text.text, `${row.label} · ${row.value}`);
      assert.ok(text.x >= 0 && text.x < scene.width);
      assert.ok(text.y >= 0 && text.y < scene.height);
    }
  }
  assert.deepEqual(panels, original);
});
