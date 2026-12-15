import type { Theme } from "@earendil-works/pi-coding-agent";

import { prepareChartPanel } from "./axes.ts";
import { layoutChart } from "./render.ts";
import { markColor, type parseChart } from "./spec.ts";
import { themeSettings } from "./theme.ts";
import { drawWedge } from "./vendor/mpl/core/draw-artists.js";
import { labelNodes } from "./vendor/mpl/core/draw-axis.js";
import { resolveFace } from "./vendor/mpl/core/fonts.js";
import { axesBox, frame, tx, ty, type Frame } from "./vendor/mpl/core/frame.js";
import { markerShape } from "./vendor/mpl/core/marks.js";
import { NO_CLIP, pathNode, rectNode } from "./vendor/mpl/core/scene.js";
import { measure, placeLayout, pxPerPt } from "./vendor/mpl/core/text.js";
import type { Artist, FrameMeta, Node, Rgb, Scene, Stroke } from "./vendor/mpl/core/types.js";
import { toPNGSync, tracer } from "./vendor/mpl/index.js";

type Palette = ReturnType<typeof themeSettings>;
type Prepared = ReturnType<typeof prepareChartPanel>;

function stroke(color: Rgb, width: number): Stroke {
  return { color, width, cap: "round", join: "round", dash: { kind: "solid" } };
}

// Use mpl's final limits and subplot bounds, including inverted axes and colorbar spacing.
function plotFrame({ box, xlim, ylim, xscale, yscale }: FrameMeta, w: number, h: number) {
  const bounds = axesBox([box.x0 / w, 1 - box.yBot / h, box.x1 / w, 1 - box.yTop / h], w, h);
  return frame(bounds, w, h, "agg", xlim, ylim, xscale, yscale);
}

function cursor(
  nodes: Node[],
  f: Frame,
  panel: Prepared,
  artists: Artist[],
  index: number,
  i: number,
  palette: Palette,
  dpi: number,
) {
  const mark = panel.marks[index]!;
  const ink = { hex: palette["text.color"], alpha: 1 };
  const shade = { hex: palette["axes.facecolor"], alpha: 0.6 };
  const accent = {
    hex: markColor("color" in mark ? mark.color : undefined, palette["axes.prop_cycle"], index),
    alpha: 1,
  };
  const { x0, x1, yTop, yBot, w, h } = f.box;
  const outline = stroke(ink, 3);
  const x = (n: number) => tx(f, n);
  const y = (n: number) => ty(f, n);
  if (mark.type === "pie") {
    const wedges = artists.filter((artist) => artist.kind === "wedge");
    const selected = wedges[i]!;
    for (const wedge of wedges) {
      const shape = drawWedge(
        {
          ...wedge,
          face: wedge === selected ? { kind: "none" } : { kind: "solid", color: shade },
          edge: wedge === selected ? { kind: "on", color: ink, widthPt: 2 } : { kind: "none" },
        },
        f,
        pxPerPt(dpi),
        NO_CLIP,
      );
      nodes.push(...shape.nodes);
    }
    const angle = ((selected.theta1 + selected.theta2) * Math.PI) / 360;
    const radius = (1 + (mark.innerRadius ?? 0)) / 2;
    return { x: x(radius * Math.cos(angle)), y: y(radius * Math.sin(angle)) };
  }
  if (mark.type === "heatmap") {
    const columns = mark.values[0]!.length;
    const cx = x(i % columns);
    const cy = y(Math.floor(i / columns));
    const width = w / columns;
    const height = h / mark.values.length;
    for (const [color, size] of [
      [{ ...shade, alpha: 1 }, 6],
      [ink, 3],
    ] as const) {
      nodes.push(
        rectNode(cx - width / 2, cy - height / 2, width, height, {
          kind: "stroke",
          stroke: stroke(color, size),
        }),
      );
    }
    return { x: cx, y: cy };
  }
  if (mark.type === "rule") {
    const vertical = panel.horizontal ? mark.y !== undefined : mark.x !== undefined;
    const pos = mark.x ?? mark.y;
    const cx = vertical ? x(pos) : (x0 + x1) / 2;
    const cy = vertical ? (yTop + yBot) / 2 : y(pos);
    nodes.push(
      rectNode(
        vertical ? cx - 2 : x0,
        vertical ? yTop : cy - 2,
        vertical ? 4 : w,
        vertical ? h : 4,
        { kind: "fill", fill: ink },
      ),
    );
    return { x: cx, y: cy };
  }
  if (mark.type === "text") return { x: x(mark.x), y: y(mark.y) };
  if (mark.type === "line" || mark.type === "area" || mark.type === "point") {
    const cx = x(mark.x[i]!);
    const value = mark.y[i];
    // Missing endpoints can lie outside mpl's automatic limits. Never point at a different sample.
    if (cx < x0 || cx > x1) return { x: Math.max(x0, Math.min(x1, cx)), y: (yTop + yBot) / 2 };
    nodes.push(rectNode(cx - 1, yTop, 2, h, { kind: "fill", fill: { ...ink, alpha: 0.6 } }));
    if (value == null) return { x: cx, y: (yTop + yBot) / 2 };
    const cy = y(value);
    nodes.push({
      kind: "markers",
      shape: markerShape("o", 15),
      xs: Float64Array.of(cx),
      ys: Float64Array.of(cy),
      ink: { kind: "fillStroke", fill: accent, stroke: outline },
    });
    return { x: cx, y: cy };
  }

  // Histograms, grouped/stacked bars and intervals all use mpl's actual bar rectangles.
  // Read their geometry rather than recomputing offsets, bin edges or signed baselines.
  const slot = panel.marks
    .slice(0, index)
    .filter((m) => m.type === "bar" || m.type === "histogram").length;
  const bar = artists.filter((a) => a.kind === "bar")[slot]!;
  const bin = mark.type === "histogram" ? bar.x.findLastIndex((edge) => edge <= mark.x[i]!) : i;
  const j = Math.max(0, bin);
  const left = x(bar.x[j]!);
  const right = x(bar.x[j]! + bar.w[j]!);
  const bottom = y(bar.y[j]!);
  const top = y(bar.y[j]! + bar.h[j]!);
  nodes.push(rectNode(x0, yTop, w, h, { kind: "fill", fill: shade }));
  nodes.push(
    rectNode(
      Math.min(left, right),
      Math.min(top, bottom),
      Math.abs(right - left),
      Math.abs(bottom - top),
      {
        kind: "fillStroke",
        fill: accent,
        stroke: outline,
      },
    ),
  );
  return {
    x: panel.horizontal ? right : (left + right) / 2,
    y: (top + bottom) / 2,
    halfHeight: Math.abs(bottom - top) / 2,
    below: !panel.horizontal && top > bottom,
  };
}

function tooltip(
  nodes: Node[],
  f: Frame,
  point: { x: number; y: number; halfHeight?: number; below?: boolean },
  label: string,
  value: string,
  palette: Palette,
  dpi: number,
) {
  const face = resolveFace(
    palette["font.family"].map((name) => [name]),
    700,
  );
  const { x0, x1, yTop, yBot } = f.box;
  const max = Math.min(420, Math.max(120, x1 - x0 - 20));
  const layout = (text: string) => measure(text, 13, dpi, face);
  // Shorten the label first. The full row remains available in the table.
  let title = label.slice(0, 80);
  let text = layout(title ? `${title} · ${value}` : value);
  while (title && text.width > max) {
    title = title.replace(/.{1,4}$/u, "");
    text = layout(title ? `${title}… · ${value}` : value);
  }
  const width = text.width + 24;
  const height = text.height + 14;
  const left = Math.max(
    2,
    Math.min(f.W - width - 2, Math.max(x0, Math.min(point.x - width / 2, x1 - width))),
  );
  const right = left + width;
  const offset = point.halfHeight ?? 0;
  const fitsAbove = point.y - offset - height - 16 >= yTop;
  const fitsBelow = point.y + offset + height + 16 <= yBot;
  const above = fitsAbove ? !point.below || !fitsBelow : !fitsBelow && !!point.below;
  // Outside the bar when possible; for a full-height bar, point back at its end from inside.
  const inside = !fitsAbove && !fitsBelow;
  const anchor = point.y + (above !== inside ? -offset : offset);
  const top = Math.max(1, Math.min(f.H - height - 1, above ? anchor - height - 16 : anchor + 16));
  const bottom = top + height;
  const tip = Math.max(left + 14, Math.min(right - 14, point.x));
  const fill = { hex: palette["text.color"], alpha: 1 };
  const color = { hex: palette["figure.facecolor"], alpha: 1 };
  const base = above ? bottom : top;
  nodes.push(
    pathNode(
      [
        ["M", tip - 8, base],
        ["L", point.x, anchor + (above ? -6 : 6)],
        ["L", tip + 8, base],
        ["Z"],
      ],
      { kind: "fill", fill },
    ),
  );
  nodes.push(
    pathNode(
      [
        ["M", left + 7, top],
        ["L", right - 7, top],
        ["Q", right, top, right, top + 7],
        ["L", right, bottom - 7],
        ["Q", right, bottom, right - 7, bottom],
        ["L", left + 7, bottom],
        ["Q", left, bottom, left, bottom - 7],
        ["L", left, top + 7],
        ["Q", left, top, left + 7, top],
        ["Z"],
      ],
      { kind: "fill", fill },
    ),
  );
  const box = placeLayout(text, left + 12, top + 7, { kind: "horizontal", ha: "left", va: "top" });
  nodes.push(...labelNodes(box, pxPerPt(dpi), color));
}

/**
 * Lay out once. Selection is a transient scene layer, never part of a saved chart.
 */
export function inspectionScene(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  const figure = layoutChart(chart, theme);
  const scene = figure.toScene();
  const palette = themeSettings(theme);
  const panels = ("panels" in chart ? chart.panels : [chart]).map(prepareChartPanel);
  return (panel: number, mark: number, position: number, row: { label: string; value: string }) => {
    const f = plotFrame(figure.meta[panel]!.frame, scene.width, scene.height);
    const nodes = [...scene.nodes];
    const point = cursor(
      nodes,
      f,
      panels[panel]!,
      figure.axes[panel]!.artists,
      mark,
      position,
      palette,
      scene.dpi,
    );
    tooltip(nodes, f, point, row.label, row.value, palette, scene.dpi);
    return { ...scene, nodes };
  };
}

export function inspectionPng(scene: Scene) {
  return Buffer.from(toPNGSync(scene, tracer)).toString("base64");
}
