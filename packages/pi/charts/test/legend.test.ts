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
  expect(figure.meta.map(({ legend }) => legend.kind)).toStrictEqual(["none", "some"]);
  const [plain, labeled] = figure.meta.map(({ frame }) => frame.box.yBot - frame.box.yTop);
  expect(plain).toBeGreaterThan(labeled! * 0.6);
});

function labeledBars(count: number, name: string, categories = 4) {
  return Array.from({ length: count }, (_, i) => ({
    type: "bar" as const,
    label: `${name} ${i + 1}`,
    y: Array.from({ length: categories }, (_, category) => category + 1),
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

it("a short legend inside the plot fits the image of a chart without one", () => {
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

it.each([
  { position: "upper left", right: false, low: false },
  { position: "upper right", right: true, low: false },
  { position: "lower left", right: false, low: true },
  { position: "lower right", right: true, low: true },
] as const)("a legend at $position sits in that corner of the plot", ({ position, right, low }) => {
  const { box, legend } = layoutVisibleLegend(costs, position);
  expect(legend.x0 - box.x0 > box.x1 - legend.x1).toBe(right);
  expect(legend.top - box.yTop > box.yBot - legend.bottom).toBe(low);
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
    const own = figure.meta[index]!.frame.box;
    const onItsSide = [bottom <= own.yTop, x1 <= own.x0, top >= own.yBot, x0 >= own.x1][index];
    expect(onItsSide, `the legend of panel ${index} is on another side`).toBe(true);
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

/** Lay out a chart as the terminal component does and return what each panel draws. */
function layoutEmbedded(spec: unknown, width: number, height: number) {
  const figure = layoutChart(parseChart(spec), undefined, { width, height });
  const image = figure.toScene();
  const panels = figure.meta.map(({ frame, legend, tight, y }) => ({
    box: frame.box,
    legend: legend.kind === "some" ? legend.value : undefined,
    tight,
    offset: y.offset,
  }));
  return { figure, image, panels };
}

/** The extent of a panel's ticks, axis labels and title, measured with its legend hidden. */
function withoutLegend(figure: ReturnType<typeof layoutChart>, index: number) {
  const ax = figure.axes[index]!;
  const shown = ax.legendSpec;
  ax.legendSpec = { kind: "off" };
  figure.toScene();
  const { tight } = figure.meta[index]!;
  ax.legendSpec = shown;
  figure.toScene();
  return tight;
}

it.each(["top", "bottom"] as const)(
  "a legend at the %s stays in the image when it needs more rows than estimated",
  (legend) => {
    const axes = { xAxis: { label: "Month" }, yAxis: { label: "Cost", format: "currency" } };
    const panel = { title: "Revenue", legend, ...axes, marks: labeledBars(14, "Monthly cost") };
    const { image, panels } = layoutEmbedded({ panels: [panel] }, 380, 180);
    const [{ box, legend: placed }] = panels as [(typeof panels)[number]];
    if (!placed) expect.fail("Expected a legend");
    expect(placed.top).toBeGreaterThanOrEqual(0);
    expect(placed.bottom).toBeLessThanOrEqual(image.height);
    expect(placed.x1 - placed.x0).toBeLessThanOrEqual(box.x1 - box.x0);
    expect(box.yBot - box.yTop).toBeGreaterThan(100);
  },
);

it("a legend above the plot counts bars last, as mpl lists them", () => {
  const marks = (["bar", "line", "bar", "line"] as const).map((type, i) => ({
    type,
    y: [3, 2, 3],
    label: i < 2 ? `Estimated monthly cost per request ${i}` : `C${i}`,
  }));
  const { image, panels } = layoutEmbedded({ panels: [{ legend: "top", marks }] }, 400, 220);
  const [{ box, legend }] = panels as [(typeof panels)[number]];
  if (!legend) expect.fail("Expected a legend");
  expect(legend.x0).toBeGreaterThanOrEqual(0);
  expect(legend.x1).toBeLessThanOrEqual(image.width);
  expect(legend.x1 - legend.x0).toBeLessThanOrEqual(box.x1 - box.x0);
});

it.each(["top", "bottom", "center"] as const)(
  "the plot grows to hold one long entry of a legend at %s",
  (legend) => {
    const label = "Total revenue from new customers, excluding refunds (USD)";
    const panel = { legend, marks: [{ type: "line", y: [1, 2], label }] };
    const { image, panels } = layoutEmbedded({ panels: [panel] }, 360, 200);
    const [{ box, legend: placed }] = panels as [(typeof panels)[number]];
    if (!placed) expect.fail("Expected a legend");
    expect(placed.x0).toBeGreaterThanOrEqual(box.x0);
    expect(placed.x1).toBeLessThanOrEqual(box.x1);
    expect(placed.x1).toBeLessThanOrEqual(image.width);
  },
);

it("two wide legends above neighboring plots do not meet", () => {
  const labels = [
    "Total revenue for the North American region",
    "Monthly revenue by geographical area in USD",
  ];
  const [first, second] = labels.map((label) => [{ type: "line", y: [1, 2], label }]);
  const spec = { panels: [first, second].map((marks) => ({ legend: "top", marks })) };
  const { panels } = layoutEmbedded(spec, 600, 360);
  const [left, right] = panels.map(({ legend }) => legend);
  if (!left || !right) expect.fail("Expected two legends");
  expect(left.x1).toBeLessThan(right.x0);
});

it("a legend above the plot leaves the axis offset readable", () => {
  const marks = [{ type: "line", label: "Total monthly revenue by region", y: [0, 1_000_000_000] }];
  const { panels } = layoutEmbedded({ legend: "top", marks }, 300, 180);
  const [{ box, legend, offset }] = panels as [(typeof panels)[number]];
  if (!legend) expect.fail("Expected a legend");
  expect(offset).toBe("1e9");
  // mpl writes the offset in 10 pt text above the top left corner of the plot.
  expect(box.yTop - legend.bottom).toBeGreaterThan(17);
});

it("legends clear ticks that change when another legend resizes the plots", () => {
  const beside = {
    legend: "left",
    marks: [
      { type: "line", label: "A", y: [100093, 100105] },
      { type: "line", label: "B", y: [100105, 100093] },
    ],
  };
  const under = { legend: "bottom", marks: [{ type: "line", label: "C", y: [1, 2] }] };
  const { figure, panels } = layoutEmbedded({ panels: [beside, under] }, 600, 180);
  const [left, bottom] = panels.map(({ legend }) => legend);
  if (!left || !bottom) expect.fail("Expected two legends");
  expect(left.x1).toBeLessThan(withoutLegend(figure, 0).x0);
  expect(bottom.top).toBeGreaterThan(withoutLegend(figure, 1).y1);
});

it("a legend beside a plot with long category names stays in the image", () => {
  const x = ["International enterprise subscriptions and professional services (worldwide)"];
  const panel = {
    horizontal: true,
    x,
    legend: "left",
    marks: [{ type: "bar", label: "Income", y: [1] }],
  };
  const { figure, panels } = layoutEmbedded({ panels: [panel] }, 300, 180);
  const [{ legend }] = panels as [(typeof panels)[number]];
  if (!legend) expect.fail("Expected a legend");
  expect(legend.x0).toBeGreaterThanOrEqual(0);
  expect(legend.x1).toBeLessThan(withoutLegend(figure, 0).x0);
});

it("a tall legend in a short embedded row ends above the next row", () => {
  const x = Array.from({ length: 8 }, (_, i) => `Customer segment ${i + 1}`);
  const stacked = (count: number): Panel => ({
    title: "Spending",
    x,
    barMode: "stack",
    xAxis: { label: "Customer" },
    marks: labeledBars(count, "Series", x.length),
  });
  const spec = { columns: 1, panels: [stacked(24), stacked(1), stacked(1)] };
  const { panels } = layoutEmbedded(spec, 380, 360);
  const [tall, next] = panels;
  if (!tall?.legend || !next?.legend) expect.fail("Expected a legend in every panel");
  expect(tall.legend.bottom).toBeLessThanOrEqual(tall.box.yBot + 2);
  expect(tall.legend.bottom).toBeLessThan(next.legend.top);
});

it("a legend does not push a long chart over the image size limit", () => {
  const x = Array.from({ length: 500 }, (_, i) => `Group ${i + 1}`);
  const marks = [{ type: "bar", label: "Requests", y: x.map(() => 1) }];
  const figure = layoutChart(parseChart({ horizontal: true, x, marks }));
  const { width, height } = figure.toScene();
  expect(width * height).toBeLessThanOrEqual(10_000_000);
  const { frame, legend } = figure.meta[0]!;
  if (legend.kind !== "some") expect.fail("Expected a legend");
  expect(legend.value.x0).toBeGreaterThan(frame.box.x1);
  expect(legend.value.x1).toBeLessThanOrEqual(width);
});

it.each(["Right", "center center", "", null, true, 0, "outside"])(
  "rejects %j as a legend position and lists the valid ones",
  (legend) => {
    expect(() => parseChart({ panels: [costs, { ...costs, legend }] })).toThrow(
      /panels\[1\]\.legend: use right, left, .*center right.*none\./,
    );
  },
);

it.each([
  { type: "pie", values: [1], labels: ["A"] },
  { type: "heatmap", values: [[1]] },
])("tells a $type panel to omit the legend, whatever its value", (mark) => {
  for (const legend of ["none", "outside"]) {
    const parse = () => parseChart({ panels: [costs, { marks: [mark], legend }] });
    expect(parse).toThrow(`panels[1].legend: a ${mark.type} has no legend. Omit legend.`);
    expect(parse).not.toThrow(/legend: use/);
  }
});

it("rejects a legend for a whole dashboard", () => {
  expect(() => parseChart({ panels: [costs], legend: "top" })).toThrow(
    "chart.legend: unknown option",
  );
});
