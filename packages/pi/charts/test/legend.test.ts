import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";

const costs: Panel = {
  title: "Cost by group",
  x: ["#1", "#2", "#3", "#4"],
  yAxis: { format: "currency" },
  marks: [
    { type: "bar", y: [0.121, 0.108, 0.139, 0.132], label: "Last before" },
    { type: "bar", y: [0.322, 0.294, 0.309, 0.362], label: "First after" },
    { type: "bar", y: [0.036, 0.075, 0.057, 0.096], label: "Second after" },
  ],
};

function checkLegendLayout(panels: Panel[]) {
  const figure = layoutChart(parseChart({ title: "Cost comparison", columns: 2, panels }));
  const { width, height } = figure.toScene();
  for (const [index, { frame, legend }] of figure.meta.entries()) {
    assert.ok(legend.kind === "some");
    assert.ok(legend.value.x0 > frame.box.x1);
    const right = index % 2 === 0 ? figure.meta[index + 1]!.tight.x0 : width;
    assert.ok(legend.value.x1 < right);
    assert.ok(legend.value.top >= frame.box.yTop);
    assert.ok(legend.value.bottom <= frame.box.yBot);
    assert.ok(legend.value.bottom < (figure.meta[index + 2]?.tight.y0 ?? height));
  }
  return figure.meta;
}

test("line and grouped bar legends clear the plots, ticks and adjacent panel", () => {
  const trend: Panel = {
    title: "Cost trend",
    marks: [{ type: "line", y: [3, 1, 4], label: "Total" }],
  };
  const [, grouped] = checkLegendLayout([trend, costs]);
  assert.deepEqual(grouped!.x.labels, costs.x);
  assert.ok(grouped!.y.labels.includes("$0.30"));
});

test("a dense legend leaves room for stacked bars, horizontal bars and the rows below", () => {
  const marks = Array.from({ length: 32 }, (_, i) => ({
    type: "bar" as const,
    label: `Estimated cost per request for model ${i + 1}`,
    y: [1, 2, 3, 4],
  }));
  const stacked: Panel = { ...costs, barMode: "stack", marks };
  const horizontal: Panel = { ...costs, horizontal: true };
  const panels = checkLegendLayout([stacked, horizontal, costs, costs, costs, costs, costs, costs]);
  assert.deepEqual(panels[1]!.y.labels, costs.x);
  const { box } = panels[0]!.frame;
  assert.ok(box.x1 - box.x0 > 300);
});
