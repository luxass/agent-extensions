import type { Theme } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("numeric-looking category names keep their order and orientation is explicit", () => {
  const panel = { ...bars, x: ["2026", "2025"] };
  const ax = layoutChart({ ...panel, marks: [...bars.marks, { type: "rule", x: "2025" }] })
    .axes[0]!;
  expect(ax.get_xticklabels().map((label) => label.get_text())).toStrictEqual(["2026", "2025"]);
  const rule = ax.artists.find((artist) => artist.kind === "line");
  expect(rule?.x[0]).toBe(1);
  const [first, second] = ax.artists.filter((artist) => artist.kind === "bar");
  if (!first || !second) expect.fail("Expected both bar series");
  expect(first.x[0]! + first.w[0]!).toBeLessThanOrEqual(second.x[0]!);

  const horizontal = layoutChart(parseChart({ ...panel, horizontal: true, barMode: "stack" }));
  const axis = horizontal.axes[0]!;
  expect(axis.get_yticklabels().map((label) => label.get_text())).toStrictEqual(["2026", "2025"]);
  const [left, right] = axis.axis();
  expect(left).toBeLessThanOrEqual(-6);
  expect(right).toBeGreaterThanOrEqual(7);
  const chart = horizontal.toSVG();
  for (const text of ["Input", "Output"]) expect(chart).toContain(text);
});

it("stacked bars accumulate each sign separately even with a rule between series", () => {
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
    expect(baselines).toStrictEqual([
      [0, 0],
      [0, 0],
      [3, -2],
    ]);
  }
});

it("a panel can combine marks, label a reference, override numeric x and leave a line gap", () => {
  const spec = parseChart({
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
  const figure = layoutChart(spec);
  const points = figure.axes[0]!.artists.filter((artist) => artist.kind === "scatter");
  expect(points.map((point) => Array.from(point.x))).toEqual(expect.arrayContaining([[1, 3], [2]]));
  const chart = figure.toSVG();
  for (const text of ["Latency", "Mean", "Peak", "SLA", "Deploy", " ms"])
    expect(chart, text).toContain(text);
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

it("isolated line and area observations are visible without connecting across a gap", () => {
  for (const type of ["line", "area"] as const) {
    // A translucent area bridging the gap would not pass the red-pixel threshold.
    const { w, pixels } = redPixels({
      marks: [{ type, y: [50, null, 80], color: "#ff0000", opacity: 1 }],
    });
    expect(
      pixels.some((p) => p.x < w / 3),
      type,
    ).toBeTruthy();
    expect(
      pixels.some((p) => p.x > (2 * w) / 3),
      type,
    ).toBeTruthy();
    expect(
      pixels.some((p) => Math.abs(p.x - w / 2) < w / 8),
      type,
    ).toBeFalsy();
    const single = redPixels({ marks: [{ type, y: [null, 50, null], color: "#ff0000" }] });
    expect(single.pixels.length, type).toBeGreaterThan(10);
    const legend = svg({ marks: [{ type, y: [1, 2, null, 4], label: "Mixed", color: "#ff0000" }] });
    expect(legend.split(">Mixed</text>")).toHaveLength(2);
  }
});

it("text above or outside a series stays inside the raster regardless of mark order", () => {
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
    expect(pixels.length).toBeGreaterThan(10);
    expect(pixels.every((p) => p.x > 0 && p.x < w - 1 && p.y > 0 && p.y < h - 1)).toBeTruthy();
  }
});

it("dashboard metrics and panels share a canvas and currency formatting", () => {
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
    expect(chart).toContain(text);
});

/** The baseline and font size of each line of text above the plots, by its content. */
function headerText(figure: ReturnType<typeof layoutChart>, lines: string[]) {
  const texts = figure.toScene().nodes.flatMap((node) => (node.kind === "text" ? [node] : []));
  return lines.map((line) => {
    const node = texts.find(({ text }) => text === line);
    if (!node) expect.fail(`Expected the line "${line}"`);
    // mpl anchors a block of text at its last line and moves the lines above it by dy.
    return { line, baseline: node.y + node.dy, size: node.sizePx };
  });
}

it("every line of a title, subtitle and metric label has its own room above the plots", () => {
  const figure = layoutChart(
    parseChart({
      title: "Usage\nAll teams",
      subtitle: "This week\nMonday to Friday",
      metrics: [{ label: "Spend\nbefore tax", value: 12 }],
      panels: [bars],
    }),
  );
  const lines = [
    "Usage",
    "All teams",
    "This week",
    "Monday to Friday",
    "Spend",
    "before tax",
    "12",
  ];
  const header = headerText(figure, lines);
  for (const [index, { line, baseline, size }] of header.entries()) {
    const above = header[index - 1];
    // A line reaches about its font size above its baseline.
    if (above) expect(baseline - above.baseline, line).toBeGreaterThanOrEqual(size);
  }
  expect(figure.meta[0]!.tight.y0).toBeGreaterThan(header.at(-1)!.baseline);
});

it("a legend above an embedded plot starts below the last line of the chart title", () => {
  const spec = {
    title: "Chart\nSecond title line",
    legend: "top",
    marks: [{ type: "line", label: "Key", y: [1, 2] }],
  };
  for (const title of [spec.title, "Chart"]) {
    const figure = layoutChart(parseChart({ ...spec, title }), undefined, {
      width: 300,
      height: 180,
    });
    const last = headerText(figure, [title.split("\n").at(-1)!])[0]!;
    const { legend } = figure.meta[0]!;
    if (legend.kind !== "some") expect.fail("Expected a legend");
    // Letters such as "g" reach about a quarter of the font size below the baseline.
    expect(legend.value.top).toBeGreaterThan(last.baseline + last.size / 4);
  }
});

it("heatmaps and donut charts can share a dashboard", () => {
  const spec = parseChart({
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
            innerRadius: 0.25,
            format: "percent",
          },
        ],
      },
    ],
  });
  const figure = layoutChart(spec);
  const wedge = figure.axes[1]!.artists.find((artist) => artist.kind === "wedge");
  expect(wedge?.width).toMatchObject({ value: 0.75 });
  const chart = figure.toSVG();
  expect(chart).toMatch(/North/);
  expect(chart).toMatch(/75%/);
});

it("message backgrounds never tint the chart, even without terminal colors", () => {
  const light = {
    appearance: "light",
    colors: {
      accent: { kind: "rgb", r: 12, g: 34, b: 56 },
      userMessageBg: { kind: "rgb", r: 30, g: 52, b: 102 },
    },
  } as unknown as Theme;
  const chart = svg(bars, light);
  expect(chart).toMatch(/#0c2238/);
  expect(chart).not.toMatch(/#1e3466/);
  expect(chart).toMatch(/fill="#ffffff"/);
  expect(svg(bars)).toMatch(/fill="#000000"/);
});

it("the figure and axes follow Pi's cached terminal background on each render", async (t) => {
  // Pi does not export the terminal cache setter from its public entry point.
  const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
  const module = new URL("./modes/interactive/theme/theme.js", sdk);
  const { getThemeByName, setTerminalColors } = (await import(module.href)) as {
    getThemeByName: (name: string) => Theme | undefined;
    setTerminalColors: (colors: { background?: { r: number; g: number; b: number } }) => void;
  };
  t.onTestFinished(() => setTerminalColors({}));
  const dark = getThemeByName("dark");
  if (!dark) expect.fail("Missing dark");
  expect(themeSettings(dark)["figure.facecolor"]).toBe("#000000");
  expect(themeSettings(getThemeByName("light"))["figure.facecolor"]).toBe("#ffffff");

  setTerminalColors({ background: { r: 5, g: 10, b: 15 } });
  const settings = themeSettings(dark);
  expect(settings["figure.facecolor"]).toBe("#050a0f");
  expect(settings["axes.facecolor"]).toBe("#050a0f");
});

it("formatters convert offsets to UTC, fractions to percentages, bytes to KiB and seconds to minutes", () => {
  expect(formatter({ format: "time" })(dateValue("2026-03-01T11:00+02:00"))).toBe("09:00");
  expect(formatter({ format: "percent" })(0.25)).toBe("25%");
  expect(formatter({ format: "bytes" })(2048)).toBe("2 KiB");
  expect(formatter({ format: "duration" })(90)).toBe("1.5 min");
});

it("ambiguous, unsupported or malformed charts never reach the renderer", () => {
  for (const [spec, path] of [
    [{ calls: [["plot", [[1, 2, 3]]]] }, "chart.calls"],
    [{ panels: [bars], marks: bars.marks }, "chart.marks"],
    [{ panels: [bars], columns: 0 }, "columns"],
    [{ marks: [{ type: "line", x: "week", y: [1] }] }, "chart.marks[0].x"],
    [{ marks: [{ type: "line", y: "cost" }] }, "chart.marks[0].y"],
    [{ marks: [{ type: "line", y: [null, null] }] }, "chart.marks[0].y"],
    [{ marks: [{ type: "point", y: [1, NaN] }] }, "chart.marks[0].y[1]"],
    [{ marks: [{ type: "line", y: [1, undefined] }] }, "chart.marks[0].y[1]"],
    [{ marks: [{ type: "bar", y: [null] }] }, "chart.marks[0].y[0]"],
    [
      { marks: [{ type: "line", y: [1], x: ["2026-02-31"] }], xAxis: { format: "date" } },
      "chart.marks[0].x",
    ],
    [{ marks: [{ type: "rule", x: 1, y: 2 }] }, "chart.marks[0]"],
    [{ marks: [{ type: "area", opacity: 3, y: [1] }] }, "chart.marks[0].opacity"],
    [{ marks: [{ type: "pie", values: [-1, 2], labels: ["a", "b"] }] }, "chart.marks[0].values"],
    [{ marks: [{ type: "heatmap", values: [[1], [1, 2]] }] }, "chart.marks[0].values[1]"],
    [
      {
        marks: [
          { type: "bar", y: [1, 2] },
          { type: "bar", y: [3] },
        ],
      },
      "chart.marks[1].x",
    ],
    [{ marks: [{ type: "scatter", y: [1] }] }, "chart.marks[0].type"],
    [
      { ...bars, marks: [...bars.marks, { type: "text", x: "missing", y: 1, text: "a" }] },
      "chart.marks[2].x",
    ],
  ] as const)
    expect(() => parseChart(spec), path).toThrow(`${path}:`);
});
