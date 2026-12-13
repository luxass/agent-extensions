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

function calendar(x: string[], format: "date" | "time") {
  const ax = axes({ x, xAxis: { format }, marks: [{ type: "line", y: x.map((_, i) => i) }] });
  const ticks = ax.spec().x.ticks;
  assert.equal(ticks.kind, "fixed");
  return {
    ticks: Array.from(ticks.locs),
    labels: ax.get_xticklabels().map((label) => label.get_text()),
    limits: ax.axis(),
  };
}

test("short date ranges use UTC midnights and include the last day", () => {
  const dates = ["2026-04-01", "2026-04-02", "2026-04-03"];
  const { ticks, labels } = calendar(dates, "date");
  assert.deepEqual(
    ticks,
    dates.map((value) => Date.parse(value)),
  );
  assert.deepEqual(labels, ["Apr 1, 2026", "Apr 2, 2026", "Apr 3, 2026"]);
  assert.deepEqual(calendar(dates.slice(0, 2), "date").labels, labels.slice(0, 2));
});

test("multi-day time ticks use whole UTC hours and show the date", () => {
  const { ticks, labels } = calendar(["2026-01-01T01:00+01:00", "2026-01-03T00:00Z"], "time");
  assert.ok(ticks.length > 2);
  assert.ok(ticks.every((tick) => tick % 3_600_000 === 0));
  assert.equal(labels[0], "2026-01-01 00:00");
  assert.equal(labels.at(-1), "2026-01-03 00:00");
});

test("one timestamp does not expand the axis by years", () => {
  for (const format of ["date", "time"] as const) {
    const { ticks, limits } = calendar(["2026-01-01T11:00"], format);
    assert.deepEqual(ticks, [Date.UTC(2026, 0, 1, 11)]);
    assert.equal(limits[1] - limits[0], format === "date" ? 172800000 : 7200000);
  }
});

test("calendar limits retain missing days around a single observation", () => {
  for (const type of ["line", "area"] as const) {
    const ax = axes({
      x: ["2026-03-01", "2026-03-02", "2026-03-03"],
      marks: [{ type, y: [null, 50, null] }],
      xAxis: { format: "date" },
    });
    const [left, right] = ax.axis();
    assert.ok(left <= Date.UTC(2026, 2, 1) && right >= Date.UTC(2026, 2, 3));
    assert.ok(right - left < 3 * 86_400_000);
  }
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
