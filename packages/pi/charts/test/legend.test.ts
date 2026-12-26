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

function labeledBars(count: number, name: string) {
  return Array.from({ length: count }, (_, i) => ({
    type: "bar" as const,
    label: `${name} ${i + 1}`,
    y: [1, 2, 3, 4],
  }));
}

function layoutLegend(panel: Panel, legend: Panel["legend"]) {
  const figure = layoutChart(parseChart({ columns: 1, panels: [{ ...panel, legend }] }));
  const { width, height } = figure.toScene();
  const { frame, legend: placed, tight } = figure.meta[0]!;
  return {
    box: frame.box,
    legend: placed.kind === "some" ? placed.value : undefined,
    tight,
    width,
    height,
  };
}

function layoutVisibleLegend(panel: Panel, position: Panel["legend"]) {
  const layout = layoutLegend(panel, position);
  if (!layout.legend) expect.fail(`Expected a legend at ${position}`);
  return { ...layout, legend: layout.legend };
}

it("a legend above the plot sits under the title in one row", () => {
  const { box, legend, tight } = layoutVisibleLegend({ ...costs, subtitle: "Per run" }, "top");
  expect(legend.bottom).toBeLessThanOrEqual(box.yTop);
  expect(legend.x0).toBeGreaterThanOrEqual(box.x0);
  expect(legend.x1).toBeLessThanOrEqual(box.x1);
  expect(legend.bottom - legend.top).toBeLessThan(30);
  // The title and subtitle need about 35 px above the legend.
  expect(legend.top - tight.y0).toBeGreaterThan(35);
});

it("a legend below or left of the plot clears the ticks and axis labels", () => {
  const labeled: Panel = { ...costs, xAxis: { label: "Group" }, yAxis: { label: "Cost" } };
  const names = ["A rather long category name", "Another long category", "Short", "Medium"];
  for (const panel of [labeled, { ...costs, x: names, horizontal: true }]) {
    const bare = layoutLegend(panel, "none");
    expect(bare.legend).toBeUndefined();

    const below = layoutVisibleLegend(panel, "bottom");
    const underPlot = bare.tight.y1 - bare.box.yBot;
    expect(below.legend.top - below.box.yBot).toBeGreaterThanOrEqual(underPlot);
    expect(below.legend.bottom).toBeLessThanOrEqual(below.height);

    const left = layoutVisibleLegend(panel, "left");
    const beforePlot = bare.box.x0 - bare.tight.x0;
    expect(left.box.x0 - left.legend.x1).toBeGreaterThanOrEqual(beforePlot);
    expect(left.legend.x0).toBeGreaterThanOrEqual(0);
    expect(left.box.x1 - left.box.x0).toBeGreaterThan(bare.box.x1 - bare.box.x0 - 20);
  }
});

it("a long legend above or below the plot wraps into rows as wide as the plot", () => {
  const marks = labeledBars(14, "Estimated cost per request for model");
  for (const side of ["top", "bottom"] as const) {
    const panel: Panel = { ...costs, barMode: "stack", marks };
    const { box, legend, height } = layoutVisibleLegend(panel, side);
    expect(legend.x1 - legend.x0).toBeLessThanOrEqual(box.x1 - box.x0);
    expect(legend.bottom - legend.top).toBeGreaterThan(100);
    expect(legend.top).toBeGreaterThanOrEqual(0);
    expect(legend.bottom).toBeLessThanOrEqual(height);
    expect(box.yBot - box.yTop).toBeGreaterThan(150);
  }
});

it("a legend inside the plot takes no room of its own", () => {
  const bare = layoutLegend(costs, "none");
  for (const position of ["best", "upper left", "center", "lower right"] as const) {
    const { box, legend, width, height } = layoutVisibleLegend(costs, position);
    expect(legend.x0).toBeGreaterThanOrEqual(box.x0);
    expect(legend.x1).toBeLessThanOrEqual(box.x1);
    expect(legend.top).toBeGreaterThanOrEqual(box.yTop);
    expect(legend.bottom).toBeLessThanOrEqual(box.yBot);
    expect([width, height]).toStrictEqual([bare.width, bare.height]);
  }
});

it("legends on different sides share a dashboard without touching another plot", () => {
  const panels: Panel[] = [
    { ...costs, legend: "top" },
    { ...costs, legend: "left" },
    { ...costs, legend: "bottom" },
    { ...costs, legend: "right" },
  ];
  const figure = layoutChart(parseChart({ title: "Cost comparison", columns: 2, panels }));
  const { width, height } = figure.toScene();
  for (const [index, { legend }] of figure.meta.entries()) {
    if (legend.kind !== "some") expect.fail("Expected a legend in every panel");
    const { x0, x1, top, bottom } = legend.value;
    expect(Math.min(x0, top)).toBeGreaterThanOrEqual(0);
    expect(x1).toBeLessThanOrEqual(width);
    expect(bottom).toBeLessThanOrEqual(height);
    for (const [other, { frame, legend: theirs }] of figure.meta.entries()) {
      if (other === index || theirs.kind !== "some") continue;
      const boxes = [
        { x0: frame.box.x0, x1: frame.box.x1, top: frame.box.yTop, bottom: frame.box.yBot },
        theirs.value,
      ];
      for (const box of boxes) {
        const apart = x1 <= box.x0 || x0 >= box.x1 || bottom <= box.top || top >= box.bottom;
        expect(apart, `the legend of panel ${index} overlaps panel ${other}`).toBe(true);
      }
    }
  }
});

it("a legend above a plot fits the width that a legend on the left leaves", () => {
  const beside: Panel = {
    ...costs,
    legend: "left",
    marks: labeledBars(3, "Estimated cost for model"),
  };
  const above: Panel = { ...costs, legend: "top", marks: labeledBars(6, "Cost for model") };
  const figure = layoutChart(parseChart({ columns: 1, panels: [beside, above] }));
  figure.toScene();
  const { frame, legend } = figure.meta[1]!;
  if (legend.kind !== "some") expect.fail("Expected a legend above the second plot");
  expect(legend.value.x1 - legend.value.x0).toBeLessThanOrEqual(frame.box.x1 - frame.box.x0);
  expect(legend.value.bottom - legend.value.top).toBeLessThan(60);
});
