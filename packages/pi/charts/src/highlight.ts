import type { Theme } from "@earendil-works/pi-coding-agent";

import { prepareChartPanel } from "./axes.ts";
import { chartNavigation } from "./navigation.ts";
import { layoutChart } from "./render.ts";
import type { parseChart } from "./spec.ts";
import { themeSettings } from "./theme.ts";
import { drawWedge } from "./vendor/mpl/core/draw-artists.js";
import { axesBox, frame, tx, ty } from "./vendor/mpl/core/frame.js";
import { markerShape } from "./vendor/mpl/core/marks.js";
import { NO_CLIP, rectNode } from "./vendor/mpl/core/scene.js";
import { pxPerPt } from "./vendor/mpl/core/text.js";
import type { Node, Scene, Stroke } from "./vendor/mpl/core/types.js";
import { toPNGSync, tracer } from "./vendor/mpl/index.js";

/**
 * Lay out once per inspection. Each selection adds a temporary layer to the original plot.
 */
export function highlightChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  const figure = layoutChart(chart, theme);
  const scene = figure.toScene();
  const { width, height } = scene;
  const panels = ("panels" in chart ? chart.panels : [chart]).map(prepareChartPanel);
  const palette = themeSettings(theme);
  const ink = { hex: palette["text.color"], alpha: 1 };
  const paper = { hex: palette["axes.facecolor"], alpha: 1 };
  const shade = { ...paper, alpha: 0.6 };
  const outline: Stroke = {
    color: ink,
    width: 3,
    cap: "round",
    join: "round",
    dash: { kind: "solid" },
  };

  return (panelIndex: number, markIndex: number, i: number): Scene => {
    const panel = panels[panelIndex]!;
    const mark = panel.marks[markIndex]!;
    const artists = figure.axes[panelIndex]!.artists;
    // Use mpl's final limits and subplot bounds, including inverted axes and colorbars.
    const { box, xlim, ylim, xscale, yscale } = figure.meta[panelIndex]!.frame;
    const { x0, x1, yTop, yBot } = box;
    const bounds = axesBox(
      [x0 / width, 1 - yBot / height, x1 / width, 1 - yTop / height],
      width,
      height,
    );
    const plot = frame(bounds, width, height, "agg", xlim, ylim, xscale, yscale);
    const x = (n: number) => tx(plot, n);
    const y = (n: number) => ty(plot, n);
    const layer: Node[] = [];

    if (mark.type === "pie") {
      const wedges = artists.filter((a) => a.kind === "wedge");
      for (const [j, wedge] of wedges.entries()) {
        const overlay = drawWedge(
          {
            ...wedge,
            face: j === i ? { kind: "none" } : { kind: "solid", color: shade },
            edge: j === i ? { kind: "on", color: ink, widthPt: 2 } : { kind: "none" },
          },
          plot,
          pxPerPt(scene.dpi),
          NO_CLIP,
        );
        layer.push(...overlay.nodes);
      }
    } else if (mark.type === "heatmap") {
      const columns = mark.values[0]!.length;
      const w = bounds.w / columns;
      const h = bounds.h / mark.values.length;
      const left = x(i % columns) - w / 2;
      const top = y(Math.floor(i / columns)) - h / 2;
      layer.push(
        rectNode(left, top, w, h, {
          kind: "stroke",
          stroke: { ...outline, color: paper, width: 6 },
        }),
      );
      layer.push(rectNode(left, top, w, h, { kind: "stroke", stroke: outline }));
    } else if (mark.type === "rule") {
      const vertical = panel.horizontal ? mark.y !== undefined : mark.x !== undefined;
      const pos = mark.x ?? mark.y;
      const fill = { kind: "fill", fill: ink } as const;
      layer.push(
        vertical
          ? rectNode(x(pos) - 2, yTop, 4, bounds.h, fill)
          : rectNode(x0, y(pos) - 2, bounds.w, 4, fill),
      );
    } else if (
      mark.type === "text" ||
      mark.type === "line" ||
      mark.type === "area" ||
      mark.type === "point"
    ) {
      const cx = x(mark.type === "text" ? mark.x : mark.x[i]!);
      const value = mark.type === "text" ? mark.y : mark.y[i];
      // A gap can have a guide, but never invent a point or snap it to another sample.
      if (cx >= x0 && cx <= x1) {
        layer.push(
          rectNode(cx - 1, yTop, 2, bounds.h, { kind: "fill", fill: { ...ink, alpha: 0.55 } }),
        );
        if (value != null)
          layer.push({
            kind: "markers",
            shape: markerShape("o", 15),
            xs: Float64Array.of(cx),
            ys: Float64Array.of(y(value)),
            ink: { kind: "stroke", stroke: outline },
          });
      }
    } else {
      // Artist arrays retain zero bars, offsets, signed baselines and histogram bin edges.
      const slot = panel.marks
        .slice(0, markIndex)
        .filter((m) => m.type === "bar" || m.type === "histogram").length;
      const bar = artists.filter((a) => a.kind === "bar")[slot]!;
      const j =
        mark.type === "histogram"
          ? Math.max(
              0,
              bar.x.findLastIndex((edge) => edge <= mark.x[i]!),
            )
          : i;
      const xa = x(bar.x[j]!);
      const xb = x(bar.x[j]! + bar.w[j]!);
      const ya = y(bar.y[j]!);
      const yb = y(bar.y[j]! + bar.h[j]!);
      const left = Math.min(xa, xb);
      const top = Math.min(ya, yb);
      const w = Math.abs(xb - xa);
      const h = Math.abs(yb - ya);
      // Shade around the bar rather than repainting it, preserving its original opacity.
      const dim = { kind: "fill", fill: shade } as const;
      layer.push(
        rectNode(x0, yTop, left - x0, bounds.h, dim),
        rectNode(left + w, yTop, x1 - left - w, bounds.h, dim),
        rectNode(left, yTop, w, top - yTop, dim),
        rectNode(left, top + h, w, yBot - top - h, dim),
        rectNode(left, top, w, h, { kind: "stroke", stroke: outline }),
      );
    }
    return { ...scene, nodes: [...scene.nodes, ...layer] };
  };
}

/**
 * Only rasterize the last position when several keys arrive between redraws.
 */
export function inspectChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  const cursor = chartNavigation(chart);
  const highlight = highlightChart(chart, theme);
  let png: string | undefined;
  return {
    footer: () => cursor.footer(),
    move(data: string) {
      if (!cursor.move(data)) return false;
      png = undefined;
      return true;
    },
    get png() {
      if (!png)
        png = Buffer.from(toPNGSync(highlight(...cursor.selected), tracer)).toString("base64");
      return png;
    },
  };
}
