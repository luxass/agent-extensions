import { expect, it } from "vitest";

import { layoutChart } from "../src/render.ts";
import { parseChart, type Panel } from "../src/spec.ts";
import { resolveFace } from "../src/vendor/mpl/core/fonts.js";
import { measure } from "../src/vendor/mpl/core/text.js";

const teams = ["R&D", "Customer support", "International enterprise subscriptions", "Ops"];

function pie(labels: string[]): Panel {
  return { marks: [{ type: "pie", labels, values: labels.map((_, i) => i + 1) }] };
}

/** Where mpl draws the labels beside the slices of one panel's pie, in px with y down. */
function pieLabels(figure: ReturnType<typeof layoutChart>, index = 0) {
  figure.toScene();
  const { box, xlim, ylim } = figure.meta[index]!.frame;
  const scale = (box.x1 - box.x0) / (xlim[1] - xlim[0]);
  const face = resolveFace([["Inter"]], 400);
  const labels = figure.axes[index]!.artists.flatMap((artist) => {
    if (artist.kind !== "text") return [];
    const { width, height } = measure(artist.text, artist.sizePt, figure.dpi, face);
    const anchor = box.x0 + (artist.x - xlim[0]) * scale;
    const x0 = artist.ha === "left" ? anchor : anchor - (artist.ha === "right" ? width : width / 2);
    const middle = box.yBot - (artist.y - ylim[0]) * scale;
    return [{ x0, x1: x0 + width, top: middle - height / 2, bottom: middle + height / 2 }];
  });
  return { box, labels, radius: scale };
}

it("the labels of a pie stay inside a narrow embedded image", () => {
  const figure = layoutChart(parseChart({ panels: [pie(teams)] }), undefined, {
    width: 300,
    height: 180,
  });
  const { width, height } = figure.toScene();
  const { labels, radius } = pieLabels(figure);
  expect(labels).toHaveLength(teams.length);
  for (const label of labels) {
    expect(Math.min(label.x0, label.top)).toBeGreaterThanOrEqual(0);
    expect(label.x1).toBeLessThanOrEqual(width);
    expect(label.bottom).toBeLessThanOrEqual(height);
  }
  // The image grows before the pie gets too small to read.
  expect(radius).toBeGreaterThan(50);
});

it("the labels of two pies side by side stay in their own half", () => {
  const figure = layoutChart(parseChart({ panels: [pie(teams), pie(teams.toReversed())] }));
  const [first, second] = [pieLabels(figure, 0), pieLabels(figure, 1)];
  expect(first.box.x1).toBeLessThanOrEqual(second.box.x0);
  for (const { box, labels } of [first, second]) {
    for (const label of labels) {
      expect(label.x0).toBeGreaterThanOrEqual(box.x0);
      expect(label.x1).toBeLessThanOrEqual(box.x1);
    }
  }
});

it("a legend left of a plot stays clear of the labels of the pie beside it", () => {
  const trend: Panel = { legend: "left", marks: [{ type: "line", y: [1, 2, 4], label: "Total" }] };
  const figure = layoutChart(parseChart({ panels: [pie(["R&D", "Customer support"]), trend] }));
  const { labels } = pieLabels(figure);
  const { legend } = figure.meta[1]!;
  if (legend.kind !== "some") expect.fail("Expected a legend");
  expect(legend.value.x0).toBeGreaterThan(Math.max(...labels.map((label) => label.x1)));
});

it("a pie keeps its size when the image has room for long labels", () => {
  const short = pieLabels(layoutChart(parseChart(pie(["A", "B", "C", "D"]))));
  const long = pieLabels(layoutChart(parseChart(pie(teams))));
  expect(long.radius).toBeCloseTo(short.radius, 0);
  for (const label of long.labels) {
    expect(label.x0).toBeGreaterThanOrEqual(long.box.x0);
    expect(label.x1).toBeLessThanOrEqual(long.box.x1);
  }
});
