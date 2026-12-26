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
  for (let i = 0; i < 100; i++) rememberChart(history, { title: String(i) });
  rememberChart(history, { title: "99" });
  expect(history).toHaveLength(10);
  expect(deserialize(history[0]!)).toStrictEqual({ title: "99" });
  expect(deserialize(history[1]!)).toStrictEqual({ title: "99" });
  expect(deserialize(history[9]!)).toStrictEqual({ title: "91" });
});

it("the byte limit drops oldest charts first and skips an oversized chart without eviction", () => {
  const history: Buffer[] = [];
  const mb = 1024 * 1024;
  const title = "x".repeat(3 * mb);
  for (const prefix of ["a", "b", "c"]) rememberChart(history, { title: prefix + title });
  expect(history).toHaveLength(2);
  expect(deserialize(history[1]!)).toStrictEqual({ title: "b" + title });
  const retained = history.slice();
  expect(rememberChart(history, { title: "z".repeat(8 * mb) })).toBe(false);
  expect(history).toStrictEqual(retained);
});
