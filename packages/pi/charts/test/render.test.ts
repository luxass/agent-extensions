import assert from "node:assert/strict";
import { test } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { formatter } from "../src/axes.ts";
import { layoutChart } from "../src/render.ts";
import { dateValue, parseChart, type Panel } from "../src/spec.ts";
import { themeSettings } from "../src/theme.ts";

function svg(spec: unknown, theme?: Theme) {
  return layoutChart(parseChart(spec), theme).toSVG();
}

const bars: Panel = {
  x: ["2025", "2026"],
  marks: [
    { type: "bar", y: [3, -4], label: "Input" },
    { type: "bar", y: [4, -2], label: "Output" },
  ],
};

test("numeric-looking category names keep their order and orientation is explicit", () => {
  const ax = layoutChart({ ...bars, marks: [...bars.marks, { type: "rule", x: "2026" }] }).axes[0]!;
  assert.deepEqual(
    ax.get_xticklabels().map((label) => label.get_text()),
    ["2025", "2026"],
  );
  const rule = ax.artists.at(-1);
  assert.ok(rule?.kind === "line");
  assert.equal(rule.x[0], 1);
  const grouped = svg(bars);
  const stacked = svg({ ...bars, barMode: "stack" });
  const horizontal = svg({ ...bars, horizontal: true, barMode: "stack" });
  assert.notEqual(grouped, stacked);
  assert.notEqual(horizontal, stacked);
  for (const text of ["Input", "Output", "2025", "2026"]) assert.ok(horizontal.includes(text));
  assert.match(stacked, />6<\/text>/);
});

test("stacked bars accumulate each sign separately even with a rule between series", () => {
  for (const horizontal of [false, true]) {
    const figure = layoutChart({
      horizontal,
      barMode: "stack",
      marks: [
        { type: "bar", y: [3, -2] },
        { type: "rule", y: 0 },
        { type: "bar", y: [-1, 4] },
        { type: "bar", y: [2, -3] },
      ],
    });
    const bars = figure.axes[0]!.artists.filter((artist) => artist.kind === "bar");
    const baselines = bars.map((bar) => Array.from(horizontal ? bar.x : bar.y));
    assert.deepEqual(baselines, [
      [0, 0],
      [0, 0],
      [3, -2],
    ]);
  }
});

test("a panel can combine marks, label a reference, override numeric x and leave a line gap", () => {
  const chart = svg({
    title: "Latency",
    x: [1, 2, 3],
    marks: [
      { type: "area", y: [100, 240, 150], opacity: 0.15 },
      { type: "line", y: [50, null, 80], label: "Mean" },
      { type: "point", x: [2], y: [240], label: "Peak" },
      { type: "rule", y: 200, style: "dashed", label: "SLA" },
      { type: "text", x: 2, y: 200, text: "Deploy" },
    ],
    yAxis: { format: "milliseconds" },
  });
  for (const text of ["Latency", "Mean", "Peak", "SLA", "Deploy", " ms"])
    assert.ok(chart.includes(text), text);
});

function redPixels(panel: Panel) {
  const { w, h, px } = layoutChart(parseChart(panel)).toRGBA();
  const pixels: { x: number; y: number }[] = [];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i]! > 220 && px[i + 1]! < 80 && px[i + 2]! < 80)
      pixels.push({ x: (i / 4) % w, y: Math.floor(i / 4 / w) });
  }
  return { w, h, pixels };
}

test("isolated line and area observations are visible without connecting across a gap", () => {
  for (const type of ["line", "area"] as const) {
    const { w, pixels } = redPixels({ marks: [{ type, y: [50, null, 80], color: "#ff0000" }] });
    assert.ok(
      pixels.some((p) => p.x < w / 3),
      type,
    );
    assert.ok(
      pixels.some((p) => p.x > (2 * w) / 3),
      type,
    );
    assert.ok(!pixels.some((p) => Math.abs(p.x - w / 2) < w / 8), type);
    const single = redPixels({ marks: [{ type, y: [null, 50, null], color: "#ff0000" }] });
    assert.ok(single.pixels.length > 10, type);
    const legend = svg({ marks: [{ type, y: [1, 2, null, 4], label: "Mixed", color: "#ff0000" }] });
    assert.equal(legend.split(">Mixed</text>").length, 2);
  }
});

test("text above or outside a series stays inside the raster regardless of mark order", () => {
  const text = { type: "text", x: 2, y: 4, text: "Peak", color: "#ff0000" } as const;
  const bar = { type: "bar" as const, y: [1, 2, 3] };
  for (const marks of [
    [text, bar],
    [bar, text],
    [
      { type: "line" as const, y: [1, 2, 3] },
      { ...text, x: 12, y: -3 },
    ],
  ]) {
    const { w, h, pixels } = redPixels({ marks });
    assert.ok(pixels.length > 10);
    assert.ok(pixels.every((p) => p.x > 0 && p.x < w - 1 && p.y > 0 && p.y < h - 1));
  }
});

test("dashboard metrics and panels share a canvas and currency formatting", () => {
  const chart = svg({
    title: "Usage",
    subtitle: "This week",
    columns: 2,
    metrics: [{ label: "Spend", value: 12.35, format: "currency", currency: "USD" }],
    panels: [
      { ...bars, title: "Sessions" },
      { title: "Cost", marks: [{ type: "histogram", x: [1, 2, 4, 8], bins: 3 }] },
    ],
  });
  for (const text of ["Spend", "$12.35", "This week", "Sessions", "Cost"])
    assert.ok(chart.includes(text));
});

test("heatmaps and donut charts can share a dashboard", () => {
  const chart = svg({
    panels: [
      {
        marks: [
          {
            type: "heatmap",
            values: [
              [1, 2],
              [4, 5],
            ],
            x: ["A", "B"],
            y: ["North", "South"],
          },
        ],
      },
      {
        marks: [
          {
            type: "pie",
            labels: ["Hit", "Miss"],
            values: [3, 1],
            innerRadius: 0.5,
            format: "percent",
          },
        ],
      },
    ],
  });
  assert.match(chart, /North/);
  assert.match(chart, /75%/);
});

test("message backgrounds never tint the chart, even without terminal colors", () => {
  const light = {
    appearance: "light",
    colors: {
      accent: { kind: "rgb", r: 12, g: 34, b: 56 },
      userMessageBg: { kind: "rgb", r: 30, g: 52, b: 102 },
    },
  } as unknown as Theme;
  const chart = svg(bars, light);
  assert.match(chart, /#0c2238/);
  assert.doesNotMatch(chart, /#1e3466/);
  assert.match(chart, /fill="#ffffff"/);
  assert.match(svg(bars), /fill="#000000"/);
});

test("the figure and axes follow Pi's cached terminal background on each render", async (t) => {
  // Pi does not export the terminal cache setter from its public entry point.
  const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
  const module = new URL("./modes/interactive/theme/theme.js", sdk);
  const { getThemeByName, setTerminalColors } = (await import(module.href)) as {
    getThemeByName: (name: string) => Theme | undefined;
    setTerminalColors: (colors: { background?: { r: number; g: number; b: number } }) => void;
  };
  t.after(() => setTerminalColors({}));
  const dark = getThemeByName("dark");
  assert.ok(dark);
  assert.equal(themeSettings(dark)["figure.facecolor"], "#000000");
  assert.equal(themeSettings(getThemeByName("light"))["figure.facecolor"], "#ffffff");

  setTerminalColors({ background: { r: 5, g: 10, b: 15 } });
  const settings = themeSettings(dark);
  assert.equal(settings["figure.facecolor"], "#050a0f");
  assert.equal(settings["axes.facecolor"], "#050a0f");
});

test("dates without a zone are UTC and number formatting runs outside the sandbox", () => {
  assert.equal(dateValue("2026-03-01T11:00"), Date.UTC(2026, 2, 1, 11));
  assert.equal(formatter({ format: "time" })(dateValue("2026-03-01T11:00+02:00")), "09:00");
  assert.equal(formatter({ format: "percent" })(0.25), "25%");
  assert.equal(formatter({ format: "bytes" })(2048), "2 KiB");
  assert.equal(formatter({ format: "duration" })(90), "1.5 min");
  assert.match(
    svg({
      marks: [{ type: "line", y: [4, 3] }],
      x: ["2026-01-01", "2026-01-08"],
      xAxis: { format: "date" },
    }),
    /Jan/,
  );
});

test("ambiguous, unsupported or malformed charts never reach the renderer", () => {
  for (const spec of [
    { calls: [["plot", [[1, 2, 3]]]] },
    { panels: [bars], marks: bars.marks },
    { panels: [bars], columns: 0 },
    { data: [], marks: [{ type: "line", x: "week", y: "cost" }] },
    { marks: [{ type: "point", y: [NaN] }] },
    { marks: [{ type: "line", y: [undefined] }] },
    { marks: [{ type: "bar", y: [null] }] },
    { marks: [{ type: "line", y: [1], x: ["2026-02-31"] }], xAxis: { format: "date" } },
    { marks: [{ type: "rule", x: 1, y: 2 }] },
    { marks: [{ type: "area", opacity: 3, y: [1] }] },
    { marks: [{ type: "pie", values: [-1, 2], labels: ["a", "b"] }] },
    { marks: [{ type: "heatmap", values: [[1], [1, 2]] }] },
    {
      marks: [
        { type: "bar", y: [1, 2] },
        { type: "bar", y: [3] },
      ],
    },
    { marks: [{ type: "scatter", y: [1] }] },
    { ...bars, marks: [...bars.marks, { type: "text", x: "missing", y: 1, text: "a" }] },
  ])
    assert.throws(() => parseChart(spec), /chart_render/);
});
