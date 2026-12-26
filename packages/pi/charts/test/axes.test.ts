import { expect, it } from "vitest";

import { layoutChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";

function axes(panel: Panel) {
  return layoutChart(parseChart(panel)).axes[0]!;
}

it("numeric bar categories preserve IDs, years and fractional values", () => {
  for (const x of [
    [123456, 123457, 123458],
    [2023, 2024, 2025],
    [0.123456, 0.123457],
  ]) {
    const ax = axes({ x, marks: [{ type: "bar", y: x.map((_, i) => i + 1) }] });
    expect(ax.get_xticklabels().map((label) => label.get_text())).toStrictEqual(x.map(String));
  }
  const years = axes({
    x: [2025, 2026],
    xAxis: { format: "integer" },
    marks: [{ type: "bar", y: [1, 2] }],
  });
  expect(years.get_xticklabels().map((label) => label.get_text())).toStrictEqual(["2025", "2026"]);
});

it("numeric axes distinguish close ticks without exposing floating point noise", () => {
  for (const format of ["number", "compact"] as const) {
    const ax = axes({ marks: [{ type: "line", y: [100001, 100002, 100003] }], yAxis: { format } });
    const labels = ax.get_yticklabels().map((label) => label.get_text());
    expect(new Set(labels).size).toBe(labels.length);
    for (const expected of ["100,001", "100,002", "100,003"]) expect(labels).toContain(expected);
  }
  const ax = axes({ marks: [{ type: "line", y: [0, 1] }], yAxis: { format: "number" } });
  expect(ax.get_yticklabels().map((label) => label.get_text())).toStrictEqual([
    "0",
    "0.2",
    "0.4",
    "0.6",
    "0.8",
    "1",
  ]);
});

it("dashboard metrics only abbreviate when requested", () => {
  const figure = layoutChart(
    parseChart({
      metrics: [
        { label: "Tokens", value: 1234567 },
        { label: "Amount", value: 123456.789, format: "number" },
        { label: "Latency", value: 123456, format: "milliseconds" },
        { label: "Hits", value: 1234567, format: "compact" },
      ],
      panels: [{ marks: [{ type: "bar", y: [1] }] }],
    }),
  );
  const svg = figure.toSVG();
  for (const value of ["1,234,567", "123,456.789", "123456 ms", "1.23M"])
    expect(svg, value).toContain(`>${value}</text>`);
});

function milliseconds(days: number) {
  return Math.round(days * 86_400_000);
}

function calendar(x: string[], format: "date" | "time") {
  const figure = layoutChart(
    parseChart({ x, xAxis: { format }, marks: [{ type: "line", y: x.map((_, i) => i) }] }),
  );
  // Read the ticks mpl actually laid out, not the locator configuration.
  figure.toSVG();
  const { ticks, labels, lim, offset } = figure.meta[0]!.x;
  return { ticks: ticks.map(milliseconds), labels, offset, span: milliseconds(lim[1] - lim[0]) };
}

it("short date ranges use UTC midnights and include the last day", () => {
  const dates = ["2026-04-01", "2026-04-02", "2026-04-03"];
  const { ticks, labels } = calendar(dates, "date");
  expect(ticks).toStrictEqual(dates.map((value) => Date.parse(value)));
  expect(labels).toStrictEqual(["Apr 01, 2026", "Apr 02, 2026", "Apr 03, 2026"]);
  expect(calendar(dates.slice(0, 2), "date").labels).toStrictEqual(labels.slice(0, 2));
});

it("multi-day time ticks use whole UTC hours and show the date", () => {
  const { ticks, labels, offset } = calendar(
    ["2026-01-01T01:00+01:00", "2026-01-03T00:00Z"],
    "time",
  );
  expect(ticks.length).toBeGreaterThan(2);
  expect(ticks.every((tick) => tick % 3_600_000 === 0)).toBeTruthy();
  expect(ticks[0]).toBe(Date.UTC(2026, 0, 1));
  expect(ticks.at(-1)).toBe(Date.UTC(2026, 0, 3));
  expect(labels[0]).toBe("Jan-01");
  expect(labels.at(-1)).toBe("Jan-03");
  expect(offset).toMatch(/2026/);
});

it("one timestamp does not expand the axis by years", () => {
  for (const format of ["date", "time"] as const) {
    const { ticks, span } = calendar(["2026-01-01T11:00"], format);
    expect(ticks).toStrictEqual([Date.UTC(2026, 0, 1, 11)]);
    expect(span).toBe(format === "date" ? 172800000 : 7200000);
  }
});

it("time labels retain seconds and milliseconds on single observations and bars", () => {
  const x = ["2026-03-01T10:12:34Z", "2026-03-01T10:15:56Z"];
  const ax = axes({ x, xAxis: { format: "time" }, marks: [{ type: "bar", y: [3, 5] }] });
  expect(ax.get_xticklabels().map((label) => label.get_text())).toStrictEqual([
    "10:12:34",
    "10:15:56",
  ]);
  const { labels } = calendar(["2026-03-01T10:01:23.456Z"], "time");
  expect(labels).toStrictEqual(["10:01:23.456"]);
});

it("text alone establishes a calendar axis", () => {
  const figure = layoutChart(
    parseChart({
      xAxis: { format: "date" },
      marks: [
        { type: "text", x: "2026-03-01", y: 1, text: "Start" },
        { type: "text", x: "2026-03-03", y: 2, text: "End" },
      ],
    }),
  );
  figure.toSVG();
  expect(figure.meta[0]!.x.labels).toStrictEqual(["Mar 01, 2026", "Mar 02, 2026", "Mar 03, 2026"]);
});

it("narrow calendar panels share the year instead of repeating it at every tick", () => {
  const panel: Panel = {
    xAxis: { format: "date" },
    x: ["2026-04-01T01:00Z", "2026-04-05T23:00Z"],
    marks: [{ type: "line", y: [1, 2] }],
  };
  const figure = layoutChart({ panels: [panel, panel] });
  figure.toSVG();
  expect(figure.meta).toHaveLength(2);
  for (const { x } of figure.meta) {
    expect(x.offset).toMatch(/2026/);
    expect(x.labels).toContain("03");
    expect(x.labels.every((label) => !label.includes("2026"))).toBeTruthy();
  }
});

it("dense time ticks rotate in narrow panels without hiding day boundaries", () => {
  const panel: Panel = {
    xAxis: { format: "time" },
    yAxis: { format: "currency" },
    x: ["2026-03-01", "2026-03-02T16:00"],
    marks: [{ type: "line", y: [152000, 154000] }],
  };
  const svg = layoutChart({ panels: [panel, panel] }).toSVG();
  expect(svg).toMatch(/<text [^>]*rotate\([^)]+\)[^>]*>Mar-02<\/text>/);
  expect(svg).toMatch(/<text [^>]*rotate\([^)]+\)[^>]*>04:00<\/text>/);
});

it("calendar limits retain missing days around a single observation", () => {
  for (const type of ["line", "area"] as const) {
    const ax = axes({
      // Both missing endpoints lie outside the one-day padding of a lone date.
      x: ["2026-03-01", "2026-03-03", "2026-03-06"],
      marks: [{ type, y: [null, 50, null] }],
      xAxis: { format: "date" },
    });
    const [left, right] = ax.axis();
    expect(milliseconds(left)).toBeLessThanOrEqual(Date.UTC(2026, 2, 1));
    expect(milliseconds(right)).toBeGreaterThanOrEqual(Date.UTC(2026, 2, 6));
    expect(right - left).toBeLessThan(6);
  }
});

it("timestamps align across data, rules and annotations in any time zone", () => {
  const ax = axes({
    xAxis: { format: "date" },
    marks: [
      { type: "text", x: "2026-03-01T22:00:00.005-02:00", y: 3, text: "Release" },
      { type: "rule", x: "2026-03-02T00:00:00.005" },
      { type: "line", x: ["2026-03-01", "2026-03-02T00:00:00.005Z"], y: [1, 2] },
    ],
  });
  const [rule, line, text] = ax.artists;
  if (rule?.kind !== "line" || line?.kind !== "line" || text?.kind !== "text")
    expect.fail("Expected two lines and a text mark");
  expect(rule.x[0]).toBe(line.x[1]);
  expect(text.x).toBe(line.x[1]);
  expect(milliseconds(text.x)).toBe(Date.UTC(2026, 2, 2) + 5);
});

it("named bar categories keep every label and grow their dashboard row", () => {
  const x = Array.from({ length: 30 }, (_, i) => `author${i}`);
  const panel: Panel = { x, marks: [{ type: "bar", y: x.map((_, i) => i + 1) }] };
  const figure = layoutChart({ columns: 1, panels: [panel, { ...panel, horizontal: true }] });
  expect(figure.axes[0]!.get_xticklabels().map((label) => label.get_text())).toStrictEqual(x);
  expect(figure.axes[1]!.get_yticklabels().map((label) => label.get_text())).toStrictEqual(x);
  expect(figure.heightIn).toBeGreaterThan(10);
  const svg = figure.toSVG();
  for (const name of x) expect(svg.split(`>${name}</text>`)).toHaveLength(3);
});

it("histogram overlays require numeric x coordinates in either order", () => {
  const hist = { type: "histogram", x: [10, 12, 15, 20], bins: 3 };
  const line = { type: "line", x: ["low", "high"], y: [1, 2] };
  for (const marks of [
    [hist, line],
    [line, hist],
  ]) {
    expect(() => parseChart({ marks })).toThrow(/marks\[\d\]\.x: histograms require numeric/);
  }
  const figure = layoutChart(parseChart({ marks: [hist, { ...line, x: [12, 15] }] }));
  const { artists } = figure.axes[0]!;
  const bins = artists.find((artist) => artist.kind === "bar");
  const overlay = artists.find((artist) => artist.kind === "line");
  if (!bins || !overlay) expect.fail("Expected histogram bars and a line overlay");
  expect([...bins.h]).toStrictEqual([2, 1, 1]);
  expect([...overlay.x]).toStrictEqual([12, 15]);
});
