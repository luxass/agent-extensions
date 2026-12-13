import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";

function axes(panel: Panel) {
  return layoutChart(parseChart(panel)).axes[0]!;
}

test("numeric bar categories preserve IDs, years and fractional values", () => {
  for (const x of [
    [123456, 123457, 123458],
    [2023, 2024, 2025],
    [0.123456, 0.123457],
  ]) {
    const ax = axes({ x, marks: [{ type: "bar", y: x.map((_, i) => i + 1) }] });
    assert.deepEqual(
      ax.get_xticklabels().map((label) => label.get_text()),
      x.map(String),
    );
  }
  const years = axes({
    x: [2025, 2026],
    xAxis: { format: "integer" },
    marks: [{ type: "bar", y: [1, 2] }],
  });
  assert.deepEqual(
    years.get_xticklabels().map((label) => label.get_text()),
    ["2025", "2026"],
  );
});

test("numeric axes distinguish close ticks without exposing floating point noise", () => {
  for (const format of ["number", "compact"] as const) {
    const ax = axes({ marks: [{ type: "line", y: [100001, 100002, 100003] }], yAxis: { format } });
    const labels = ax.get_yticklabels().map((label) => label.get_text());
    assert.equal(new Set(labels).size, labels.length);
    for (const expected of ["100,001", "100,002", "100,003"]) assert.ok(labels.includes(expected));
  }
  const ax = axes({ marks: [{ type: "line", y: [0, 1] }], yAxis: { format: "number" } });
  assert.deepEqual(
    ax.get_yticklabels().map((label) => label.get_text()),
    ["0", "0.2", "0.4", "0.6", "0.8", "1"],
  );
});

test("dashboard metrics only abbreviate when requested", () => {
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
    assert.ok(svg.includes(`>${value}</text>`), value);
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

test("short date ranges use UTC midnights and include the last day", () => {
  const dates = ["2026-04-01", "2026-04-02", "2026-04-03"];
  const { ticks, labels } = calendar(dates, "date");
  assert.deepEqual(
    ticks,
    dates.map((value) => Date.parse(value)),
  );
  assert.deepEqual(labels, ["Apr 01, 2026", "Apr 02, 2026", "Apr 03, 2026"]);
  assert.deepEqual(calendar(dates.slice(0, 2), "date").labels, labels.slice(0, 2));
});

test("multi-day time ticks use whole UTC hours and show the date", () => {
  const { ticks, labels, offset } = calendar(
    ["2026-01-01T01:00+01:00", "2026-01-03T00:00Z"],
    "time",
  );
  assert.ok(ticks.length > 2);
  assert.ok(ticks.every((tick) => tick % 3_600_000 === 0));
  assert.equal(ticks[0], Date.UTC(2026, 0, 1));
  assert.equal(ticks.at(-1), Date.UTC(2026, 0, 3));
  assert.equal(labels[0], "Jan-01");
  assert.equal(labels.at(-1), "Jan-03");
  assert.match(offset, /2026/);
});

test("one timestamp does not expand the axis by years", () => {
  for (const format of ["date", "time"] as const) {
    const { ticks, span } = calendar(["2026-01-01T11:00"], format);
    assert.deepEqual(ticks, [Date.UTC(2026, 0, 1, 11)]);
    assert.equal(span, format === "date" ? 172800000 : 7200000);
  }
});

test("time labels retain seconds and milliseconds on single observations and bars", () => {
  const x = ["2026-03-01T10:12:34Z", "2026-03-01T10:15:56Z"];
  const ax = axes({ x, xAxis: { format: "time" }, marks: [{ type: "bar", y: [3, 5] }] });
  assert.deepEqual(
    ax.get_xticklabels().map((label) => label.get_text()),
    ["10:12:34", "10:15:56"],
  );
  const { labels } = calendar(["2026-03-01T10:01:23.456Z"], "time");
  assert.deepEqual(labels, ["10:01:23.456"]);
});

test("text alone establishes a calendar axis", () => {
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
  assert.deepEqual(figure.meta[0]!.x.labels, ["Mar 01, 2026", "Mar 02, 2026", "Mar 03, 2026"]);
});

test("narrow calendar panels share the year instead of repeating it at every tick", () => {
  const panel: Panel = {
    xAxis: { format: "date" },
    x: ["2026-04-01T01:00Z", "2026-04-05T23:00Z"],
    marks: [{ type: "line", y: [1, 2] }],
  };
  const figure = layoutChart({ panels: [panel, panel] });
  figure.toSVG();
  for (const { x } of figure.meta) {
    assert.match(x.offset, /2026/);
    assert.ok(x.labels.every((label) => !label.includes("2026")));
  }
});

test("dense time ticks rotate in narrow panels without hiding day boundaries", () => {
  const panel: Panel = {
    xAxis: { format: "time" },
    yAxis: { format: "currency" },
    x: ["2026-03-01", "2026-03-02T16:00"],
    marks: [{ type: "line", y: [152000, 154000] }],
  };
  const svg = layoutChart({ panels: [panel, panel] }).toSVG();
  assert.match(svg, /<text [^>]*rotate\([^)]+\)[^>]*>Mar-02<\/text>/);
  assert.match(svg, /<text [^>]*rotate\([^)]+\)[^>]*>04:00<\/text>/);
});

test("calendar limits retain missing days around a single observation", () => {
  for (const type of ["line", "area"] as const) {
    const ax = axes({
      x: ["2026-03-01", "2026-03-02", "2026-03-03"],
      marks: [{ type, y: [null, 50, null] }],
      xAxis: { format: "date" },
    });
    const [left, right] = ax.axis();
    assert.ok(milliseconds(left) <= Date.UTC(2026, 2, 1));
    assert.ok(milliseconds(right) >= Date.UTC(2026, 2, 3));
    assert.ok(right - left < 3);
  }
});

test("timestamps align across data, rules and annotations in any time zone", () => {
  const ax = axes({
    xAxis: { format: "date" },
    marks: [
      { type: "text", x: "2026-03-01T22:00:00.005-02:00", y: 3, text: "Release" },
      { type: "rule", x: "2026-03-02T00:00:00.005" },
      { type: "line", x: ["2026-03-01", "2026-03-02T00:00:00.005Z"], y: [1, 2] },
    ],
  });
  const [rule, line, text] = ax.artists;
  assert.ok(rule?.kind === "line" && line?.kind === "line" && text?.kind === "text");
  assert.equal(rule.x[0], line.x[1]);
  assert.equal(text.x, line.x[1]);
  assert.equal(milliseconds(text.x), Date.UTC(2026, 2, 2) + 5);
});

test("named bar categories keep every label and grow their dashboard row", () => {
  const x = Array.from({ length: 30 }, (_, i) => `author${i}`);
  const panel: Panel = { x, marks: [{ type: "bar", y: x.map((_, i) => i + 1) }] };
  const figure = layoutChart({ columns: 1, panels: [panel, { ...panel, horizontal: true }] });
  assert.deepEqual(
    figure.axes[0]!.get_xticklabels().map((label) => label.get_text()),
    x,
  );
  assert.deepEqual(
    figure.axes[1]!.get_yticklabels().map((label) => label.get_text()),
    x,
  );
  assert.ok(figure.heightIn > 10);
  const svg = figure.toSVG();
  for (const name of x) assert.equal(svg.split(`>${name}</text>`).length, 3);
});

test("histogram overlays require numeric x coordinates in either order", () => {
  const hist = { type: "histogram", x: [10, 12, 15, 20], bins: 3 };
  const line = { type: "line", x: ["low", "high"], y: [1, 2] };
  for (const marks of [
    [hist, line],
    [line, hist],
  ]) {
    assert.throws(() => parseChart({ marks }), /marks\[\d\]\.x: histograms require numeric/);
  }
  assert.doesNotThrow(() => layoutChart(parseChart({ marks: [hist, { ...line, x: [12, 15] }] })));
});
