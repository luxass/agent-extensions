import { deserialize, serialize } from "node:v8";

import { expect, it } from "vitest";

import { chartListLabel, rememberChart } from "../src/history.ts";

it("chart list labels stay on one line and identify untitled charts and dashboards", () => {
  const bar = { marks: [{ type: "bar", y: [1] }] };
  const title = "Build\u001b[31m\nresults\u202e";
  expect(chartListLabel(serialize({ ...bar, title }), 0)).toBe("1  Build results");
  expect(chartListLabel(serialize(bar), 1)).toBe("2  Untitled bar chart");
  expect(chartListLabel(serialize({ panels: [bar, bar] }), 9)).toBe("10  Dashboard · 2 panels");
});

it("retain only the ten newest renders, including repeated specifications", () => {
  const history: Buffer[] = [];
  const marks = [{ type: "bar", y: [1] }];
  for (let i = 0; i < 10; i++) rememberChart(history, { title: String(i), marks });
  rememberChart(history, { title: "9", marks });
  expect(history).toHaveLength(10);
  expect(deserialize(history[0]!)).toStrictEqual({ title: "9", marks });
  expect(deserialize(history[1]!)).toStrictEqual({ title: "9", marks });
  expect(deserialize(history[9]!)).toStrictEqual({ title: "1", marks });
});

it("the byte limit drops oldest charts first and skips an oversized chart without eviction", () => {
  const history: Buffer[] = [];
  // Four full series take about 3.4 MiB. Titles alone are limited to 200 characters.
  const samples = Array.from({ length: 100_000 }, (_, i) => i + 0.5);
  const marks = Array.from({ length: 10 }, () => ({ type: "line", y: [...samples] }));
  for (const title of ["a", "b", "c"]) rememberChart(history, { title, marks: marks.slice(0, 4) });
  expect(history).toHaveLength(2);
  expect(chartListLabel(history[1]!, 1)).toBe("2  b");
  const retained = history.slice();
  expect(rememberChart(history, { marks })).toBe(false);
  expect(history).toStrictEqual(retained);
});
