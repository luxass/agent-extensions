import assert from "node:assert/strict";
import { test } from "node:test";

import { chartNavigation } from "../src/navigation.ts";

test("follow the same x across sparse series and intervening rules without filling gaps", () => {
  const cursor = chartNavigation({
    xAxis: { format: "integer" },
    marks: [
      { type: "line", x: [1, 3, 5], y: [3, null, 6] },
      { type: "rule", x: 2.5 },
      { type: "point", x: [3, 4], y: [9, 8] },
    ],
  });
  cursor.move("\u001b[C");
  assert.equal(cursor.footer().value, "2/3  3 · No data");
  cursor.move("\u001b[B");
  assert.equal(cursor.footer().value, "1/1  X · 2.5");
  cursor.move("\u001b[B");
  assert.equal(cursor.footer().value, "1/2  3 · 9");
  cursor.move("\u001b[B");
  assert.equal(cursor.footer().value, "2/3  3 · No data");
  cursor.move("\u001b[F");
  cursor.move("\u001b[C");
  assert.equal(cursor.footer().value, "3/3  5 · 6");
  cursor.move("\u001b[H");
  cursor.move("\u001b[D");
  assert.equal(cursor.footer().value, "1/3  1 · 3");
});

test("read original heatmap coordinates and histogram samples, including duplicates", () => {
  const cursor = chartNavigation({
    panels: [
      {
        marks: [
          {
            type: "heatmap",
            x: ["A", "B"],
            y: ["top", "bottom"],
            values: [
              [1, 2],
              [3, 4],
            ],
          },
        ],
      },
      { marks: [{ type: "histogram", x: [4, 2, 2] }] },
    ],
  });
  cursor.move("\u001b[F");
  assert.equal(cursor.footer().value, "4/4  B · bottom · 4");
  cursor.move("\t");
  cursor.move("\u001b[F");
  assert.equal(cursor.footer().value, "3/3  Sample 3 · 2");
});

test("keep labels on one terminal line and format billed amounts without float noise", () => {
  const cursor = chartNavigation({
    title: "A\n\u001b[31mreport",
    x: ["build\u001b[2J", "test"],
    yAxis: { format: "currency" },
    marks: [{ type: "bar", y: [0.44881400000000005, 0.0000000000000000000003] }],
  });
  assert.equal(cursor.footer().status, "A report · bar");
  assert.equal(cursor.footer().value, "1/2  build · $0.448814");
  cursor.move("\u001b[C");
  assert.match(cursor.footer().value, /3e-22 USD/);
});
