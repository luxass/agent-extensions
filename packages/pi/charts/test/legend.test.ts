import { expect, it } from "vitest";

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

function checkLegendLayout(panels: Panel[], embedded?: { width: number; height: number }) {
  const chart = parseChart({ title: "Cost comparison", columns: 2, panels });
  const figure = layoutChart(chart, undefined, embedded);
  const { width, height } = figure.toScene();
  for (const [index, { frame, legend }] of figure.meta.entries()) {
    if (legend.kind !== "some") expect.fail("Expected a legend in every panel");
    expect(legend.value.x0).toBeGreaterThan(frame.box.x1);
    const right = index % 2 === 0 ? figure.meta[index + 1]!.tight.x0 : width;
    expect(legend.value.x1).toBeLessThan(right);
    expect(legend.value.top).toBeGreaterThanOrEqual(frame.box.yTop);
    expect(legend.value.bottom).toBeLessThanOrEqual(frame.box.yBot);
    expect(legend.value.bottom).toBeLessThan(figure.meta[index + 2]?.tight.y0 ?? height);
  }
  return figure.meta;
}

it("line and grouped bar legends clear the plots, ticks and adjacent panel", () => {
  const trend: Panel = {
    title: "Cost trend",
    marks: [{ type: "line", y: [3, 1, 4], label: "Total" }],
  };
  const [, grouped] = checkLegendLayout([trend, costs]);
  expect(grouped!.x.labels).toStrictEqual(costs.x);
  expect(grouped!.y.labels).toContain("$0.30");
});

it("a dense legend leaves room for stacked bars, horizontal bars and the rows below", () => {
  const marks = Array.from({ length: 32 }, (_, i) => ({
    type: "bar" as const,
    label: `Estimated cost per request for model ${i + 1}`,
    y: [1, 2, 3, 4],
  }));
  const stacked: Panel = { ...costs, barMode: "stack", marks };
  const horizontal: Panel = { ...costs, horizontal: true };
  const panels = checkLegendLayout([stacked, horizontal, costs, costs, costs, costs, costs, costs]);
  expect(panels[1]!.y.labels).toStrictEqual(costs.x);
  const { box } = panels[0]!.frame;
  expect(box.x1 - box.x0).toBeGreaterThan(300);
});

it("legends stay beside the plots when the terminal sets the size of an embedded grid", () => {
  const [first] = checkLegendLayout([costs, costs], { width: 760, height: 220 });
  const { box } = first!.frame;
  expect(box.x1 - box.x0).toBeGreaterThan(250);
});

it("an embedded row without a legend keeps its share of the height", () => {
  const trend: Panel = { title: "Cost trend", marks: [{ type: "line", y: [3, 1, 4] }] };
  const chart = parseChart({ columns: 1, panels: [trend, costs] });
  const figure = layoutChart(chart, undefined, { width: 760, height: 360 });
  figure.toScene();
  const [plain, labeled] = figure.meta.map(({ frame }) => frame.box.yBot - frame.box.yTop);
  expect(plain).toBeGreaterThan(labeled! * 0.6);
});
