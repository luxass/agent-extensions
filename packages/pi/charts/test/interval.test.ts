import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";

const interval = { type: "interval" as const, start: [0, 1.5], end: [3, 2], color: "teal" };

function draw(panel: Panel) {
  const figure = layoutChart(parseChart(panel));
  const svg = figure.toSVG();
  assert.doesNotMatch(svg, /NaN|Infinity/);
  const [bar] = figure.axes[0]!.artists;
  assert.ok(bar?.kind === "bar");
  const { x, y } = figure.meta[0]!;
  return { bar, x, y };
}

test("horizontal intervals run from start to end with the first named lane on top", () => {
  const { bar, x, y } = draw({
    title: "Runs",
    horizontal: true,
    x: ["A", "B"],
    yAxis: { format: "duration" },
    marks: [interval],
  });
  assert.equal(bar.orientation, "horizontal");
  assert.deepEqual([...bar.x], [0, 1.5]);
  assert.deepEqual([...bar.w], [3, 0.5]);
  assert.deepEqual(
    bar.y.map((base, i) => base + bar.h[i]! / 2),
    Float64Array.of(0, 1),
  );
  assert.deepEqual(y.labels, ["A", "B"]);
  assert.ok(y.lim[0] > y.lim[1]);
  assert.ok(x.labels.includes("2 s"));
  assert.ok(x.labels.every((label) => label.endsWith(" s")));
});

test("vertical intervals keep negative baselines and space numeric categories equally", () => {
  const { bar, x, y } = draw({
    marks: [{ type: "interval", x: [90, 2, 15], start: [-8, -5, -2], end: [-3, -4.5, -2] }],
  });
  assert.equal(bar.orientation, "vertical");
  assert.deepEqual([...bar.y], [-8, -5, -2]);
  assert.deepEqual([...bar.h], [5, 0.5, 0]);
  assert.deepEqual(
    bar.x.map((base, i) => base + bar.w[i]! / 2),
    Float64Array.of(0, 1, 2),
  );
  assert.deepEqual(x.labels, ["90", "2", "15"]);
  assert.ok(y.lim[0] <= -8 && y.lim[1] >= -2 && y.lim[1] < 0);
});

test("percent formatting changes only the value labels, not the offsets or lane numbers", () => {
  const { bar, x, y } = draw({
    yAxis: { format: "percent" },
    marks: [{ type: "interval", start: [0.25, 0.5], end: [0.5, 0.75] }],
  });
  assert.deepEqual([...bar.y], [0.25, 0.5]);
  assert.deepEqual([...bar.h], [0.25, 0.25]);
  assert.deepEqual(x.labels, ["0", "1"]);
  assert.ok(y.labels.includes("50%"));
  assert.ok(y.lim[0] > 0 && y.lim[0] <= 0.25 && y.lim[1] >= 0.75);
});

test("nearby baselines cannot clip either end of the interval range", () => {
  for (const horizontal of [false, true]) {
    const { x, y } = draw({
      horizontal,
      marks: [{ type: "interval", start: [-0.000001, 0, 3], end: [0, 2, 3.000001] }],
    });
    const [min, max] = (horizontal ? x : y).lim;
    assert.ok(min <= -0.000001 && max >= 3.000001);
  }
});

test("zero-duration lanes keep their labels and a usable axis without a minimum bar width", () => {
  for (const offset of [0, 7]) {
    const { bar, x, y } = draw({
      horizontal: true,
      x: ["Instant"],
      marks: [{ type: "interval", start: [offset], end: [offset] }],
    });
    assert.deepEqual(y.labels, ["Instant"]);
    assert.deepEqual([...bar.x], [offset]);
    assert.deepEqual([...bar.w], [0]);
    assert.ok(x.lim[0] < offset && x.lim[1] > offset);
  }
});

test("interval errors identify invalid endpoints, reversed ranges and unsupported options together", () => {
  const bad = {
    type: "interval",
    start: [null, "1", NaN, 3, -Number.MAX_VALUE],
    end: [Infinity, null, "2", 2, Number.MAX_VALUE],
    y: [3],
    color: "invalid",
    opacity: 2,
  };
  assert.throws(
    () => parseChart({ panels: [{ marks: [bad] }] }),
    (error: Error) => {
      for (const key of [
        "start[0]",
        "start[1]",
        "start[2]",
        "end[0]",
        "end[1]",
        "end[2]",
        "end[4]",
        "y",
        "color",
        "opacity",
      ]) {
        assert.ok(error.message.includes(`panels[0].marks[0].${key}:`), error.message);
      }
      assert.match(error.message, /end\[3\]: .*start\[3\]/);
      return true;
    },
  );
});

test("intervals require matching nonempty arrays of at most 500 entries", () => {
  const lanes = Array.from({ length: 500 }, (_, i) => i);
  const tooMany = [...lanes, 500];
  assert.doesNotThrow(() =>
    parseChart({ x: lanes, marks: [{ ...interval, start: lanes, end: lanes }] }),
  );
  for (const key of ["start", "end"]) {
    for (const value of [undefined, [], 1, [1]]) {
      assert.throws(
        () => parseChart({ x: ["A", "B"], marks: [{ ...interval, [key]: value }] }),
        new RegExp(`chart\\.marks\\[0\\]\\.${key}:`),
      );
    }
  }
  assert.throws(
    () => parseChart({ marks: [{ ...interval, start: tooMany, end: tooMany }] }),
    /\.start: .*500[\s\S]*\.end: .*500/,
  );
  assert.throws(() => parseChart({ marks: [{ ...interval, end: [3] }] }), /\.end: .*expected 2/);
  assert.throws(() => parseChart({ x: Array<string>(2), marks: [interval] }), /chart\.x\[0\]:/);
  assert.throws(() => parseChart({ x: tooMany, marks: [interval] }), /chart\.x: .*500/);
  assert.throws(() => parseChart({ x: [1, "B"], marks: [interval] }), /chart\.x: use all numbers/);
  assert.throws(
    () => parseChart({ x: [1, 2], marks: [{ ...interval, x: [2, 3] }] }),
    /\.x: categories must match/,
  );
});

test("intervals allow separate panels but reject overlays, multiple marks and bar modes", () => {
  const bar = { type: "bar", y: [1, 2] };
  assert.doesNotThrow(() => parseChart({ panels: [{ marks: [interval] }, { marks: [bar] }] }));
  for (const marks of [
    [interval, interval],
    [bar, interval],
    [interval, { type: "rule", y: 1 }],
  ]) {
    assert.throws(() => parseChart({ marks }), /marks\[\d\]: use one interval mark alone/);
  }
  for (const barMode of ["stack", "group"]) {
    assert.throws(() => parseChart({ marks: [interval], barMode }), /chart\.barMode: .*bar marks/);
  }
});
