import type { Theme } from "@earendil-works/pi-coding-agent";

import { calendarAxis, categoryTicks, decorateAxes, formatter, prepareChartPanel } from "./axes.ts";
import { markColor, type parseChart } from "./spec.ts";
import { themeSettings } from "./theme.ts";
import { resolveFace } from "./vendor/mpl/core/fonts.js";
import { measure } from "./vendor/mpl/core/text.js";
import { allFonts } from "./vendor/mpl/fonts/all.js";
import { type Axes, Figure, registerFonts } from "./vendor/mpl/index.js";

registerFonts(...allFonts);

const dpi = 100;
const legendFontSize = 9;
// mpl sizes the padding of a legend in multiples of its font size.
const legendEm = (legendFontSize * dpi) / 72;

type Palette = ReturnType<typeof themeSettings>;
type PreparedPanel = ReturnType<typeof prepareChartPanel>;

type Annotation = { x: number; y: number; text: string; color: string };
type LegendLabel = { width: number; height: number };

const legendPosition = (panel: PreparedPanel) => panel.legend ?? "right";
// These sides hold ticks, axis labels and the title. mpl reports their sizes only after a
// layout, so layoutChart places these legends in a second step.
const measuredLegendSides = new Set(["left", "top", "bottom"]);

/** Sizes of the entries mpl will list. It skips marks without a label and hidden "_" labels. */
function legendLabels(panel: PreparedPanel, face: ReturnType<typeof resolveFace>) {
  return panel.marks.flatMap((mark): LegendLabel[] => {
    if (!("label" in mark) || !mark.label || mark.label.startsWith("_")) return [];
    const label = measure(mark.label, legendFontSize, dpi, face);
    // The 7 px cover the space between two entries.
    return [{ width: Math.ceil(label.width), height: Math.ceil(label.height) + 7 }];
  });
}

/** Use the most columns that fit the plot's width. */
function legendGrid(labels: LegendLabel[], available: number) {
  for (let columns = labels.length; columns > 1; columns--) {
    // mpl fills a legend column by column. The first columns take the entries left over.
    const rows = Math.floor(labels.length / columns);
    const longer = labels.length % columns;
    // Borders take 0.8 em in total. A column adds 2.8 em for its handle and 2 em to the next.
    let width = -1.2 * legendEm;
    let first = 0;
    for (let column = 0; column < columns; column++) {
      const next = first + rows + (column < longer ? 1 : 0);
      width += Math.max(...labels.slice(first, next).map((label) => label.width));
      width += 4.8 * legendEm;
      first = next;
    }
    if (width <= available) return { columns, rows: rows + (longer ? 1 : 0) };
  }
  return { columns: 1, rows: labels.length };
}

function drawTitle(ax: Axes, panel: PreparedPanel, pad?: number) {
  if (panel.title || panel.subtitle)
    ax.set_title([panel.title, panel.subtitle].filter(Boolean).join("\n"), { loc: "left", pad });
}

/** Put a legend to the left, above or below a plot that mpl has laid out. Lay out again afterwards. */
function placeLegendOutside(
  ax: Axes,
  panel: PreparedPanel,
  labels: LegendLabel[],
  { frame, tight }: Figure["meta"][number],
  titlePad: number,
) {
  const position = legendPosition(panel);
  const fontsize = legendFontSize;
  const { box } = frame;
  // borderaxespad moves the legend away from its anchor on the plot's edge, past the ticks.
  if (position === "left") {
    const borderaxespad = (box.x0 - tight.x0) / legendEm + 1;
    ax.legend({ loc: "center right", bbox_to_anchor: [0, 0.5], borderaxespad, fontsize });
    return;
  }
  const { columns, rows } = legendGrid(labels, box.x1 - box.x0);
  if (position === "bottom") {
    const borderaxespad = (tight.y1 - box.yBot) / legendEm + 0.3;
    const anchor = { loc: "upper center", bbox_to_anchor: [0.5, 0], borderaxespad };
    ax.legend({ ...anchor, ncols: columns, fontsize });
    return;
  }
  const height = 0.8 * legendEm + rows * Math.max(...labels.map((label) => label.height));
  ax.legend({
    loc: "lower center",
    bbox_to_anchor: [0.5, 1],
    borderaxespad: 0,
    ncols: columns,
    fontsize,
  });
  // The title pad is in points. Keep the title above the legend.
  drawTitle(ax, panel, titlePad + (height * 72) / dpi);
}

// tight_layout gives every gap between two columns or rows the size of the largest one.
// The space before the first and after the last becomes a margin of the image.
function legendSpace(before: number[], after: number[]) {
  let gap = 0;
  for (let i = 1; i < before.length; i++) gap = Math.max(gap, after[i - 1]! + before[i]!);
  return before[0]! + gap * (before.length - 1) + after.at(-1)!;
}

// mpl does not include text in autoscaling. Reserve space after plotting all data,
// then align labels at the left and right edges toward the plot interior.
function drawAnnotations(ax: Axes, annotations: Annotation[]) {
  if (!annotations.length) return;
  const [left, right, bottom, top] = ax.axis();
  const xmin = Math.min(left, ...annotations.map((a) => a.x));
  const xmax = Math.max(right, ...annotations.map((a) => a.x));
  const ymin = Math.min(bottom, ...annotations.map((a) => a.y));
  const ymax = Math.max(top, ...annotations.map((a) => a.y));
  const padding = (ymax - ymin) * 0.12;
  const limit = Math.max(top, ...annotations.map((a) => a.y + padding * a.text.split("\n").length));
  if (xmin !== left || xmax !== right) ax.set_xlim(xmin, xmax);
  if (ymin !== bottom || limit !== top) ax.set_ylim(ymin, limit);
  for (const { x, y, text, color } of annotations) {
    const fraction = (x - xmin) / (xmax - xmin);
    const ha = fraction < 0.25 ? "left" : fraction > 0.75 ? "right" : "center";
    ax.text(x, y, text, { color, ha, va: "bottom" });
  }
}

// Each bar series occupies one slot in a group, or starts at the cumulative
// total on its side of zero. mpl accepts the same positions in either direction.
function layoutBars(panel: PreparedPanel) {
  const count = panel.marks.filter((mark) => mark.type === "bar").length;
  const positive: number[] = [];
  const negative: number[] = [];
  let slot = 0;
  return panel.marks.map((mark) => {
    if (mark.type !== "bar") return mark;
    if (panel.barMode !== "stack") {
      const thickness = 0.8 / count;
      const offset = (slot++ - (count - 1) / 2) * thickness;
      return { ...mark, x: mark.x.map((i) => i + offset), thickness, baseline: 0 };
    }
    const baseline = mark.y.map((value, i) => {
      const totals = value < 0 ? negative : positive;
      const start = totals[i] ?? 0;
      totals[i] = start + value;
      return start;
    });
    return { ...mark, thickness: 0.8, baseline };
  });
}

function drawPanel(ax: Axes, panel: PreparedPanel, palette: Palette, width: number) {
  const { horizontal } = panel;
  const annotations: Annotation[] = [];
  calendarAxis(ax, panel, width);
  drawTitle(ax, panel);
  for (const [index, mark] of layoutBars(panel).entries()) {
    if (mark.type === "pie") {
      const radius = mark.innerRadius ?? 0;
      const pie = ax.pie(mark.values, {
        startangle: 90,
        labels: mark.labels,
        wedgeprops: { width: 1 - radius, edgecolor: palette["figure.facecolor"], linewidth: 1.5 },
      });
      if (mark.format)
        ax.pie_label(pie, "{frac:.0%}", {
          distance: 0.6 + radius * 0.4,
          textprops: { color: palette["figure.facecolor"], fontweight: "bold" },
        });
      return;
    }
    if (mark.type === "heatmap") {
      ax.grid(false);
      const heat = ax.imshow(mark.values, { aspect: "auto" });
      ax.fig.colorbar(heat);
      if (mark.x) categoryTicks(ax, mark.x, false, width);
      if (mark.y) categoryTicks(ax, mark.y, true, width);
      return;
    }
    const color = markColor(mark.color, palette["axes.prop_cycle"], index);
    if (mark.type === "text") {
      annotations.push({ ...mark, color });
      continue;
    }
    const paint = { color, alpha: mark.opacity };
    const style = { ...paint, label: mark.label };
    if (mark.type === "rule") {
      const options = { ...style, linestyle: mark.style ?? "dashed", linewidth: 1.3 };
      const pos = mark.x ?? mark.y;
      const vertical = horizontal ? mark.y !== undefined : mark.x !== undefined;
      if (vertical) ax.axvline(pos, options);
      else ax.axhline(pos, options);
      continue;
    }
    if (mark.type === "histogram") {
      ax.hist(mark.x, { ...style, bins: mark.bins ?? 10 });
      continue;
    }
    const { x, y } = mark;
    if (mark.type === "bar") {
      if (horizontal) ax.barh(x, y, { ...style, height: mark.thickness, left: mark.baseline });
      else ax.bar(x, y, { ...style, width: mark.thickness, bottom: mark.baseline });
      continue;
    }
    if (mark.type === "point") {
      ax.scatter(x, y, style);
      continue;
    }
    // A lone observation has no segment or area. Mark it without adding a legend entry.
    const isolated: number[] = [];
    for (let i = 0; i < y.length; i++) {
      if (y[i] != null && y[i - 1] == null && y[i + 1] == null) isolated.push(i);
    }
    if (isolated.length)
      ax.scatter(
        isolated.map((i) => x[i]!),
        isolated.map((i) => y[i]!),
        paint,
      );
    if (mark.type === "line") ax.plot(x, y, style);
    else ax.fill_between(x, y, 0, { ...style, alpha: mark.opacity ?? 0.25 });
  }
  drawAnnotations(ax, annotations);
  decorateAxes(ax, panel, width);
  const position = legendPosition(panel);
  if (position === "right")
    ax.legend({ loc: "upper left", bbox_to_anchor: [1, 1], fontsize: legendFontSize });
  else if (position !== "none" && !measuredLegendSides.has(position))
    ax.legend({ loc: position, fontsize: legendFontSize });
}

/** Place marks, labels and metrics on the same figure for single charts and dashboards. */
export function layoutChart(
  chart: ReturnType<typeof parseChart>,
  theme?: Theme,
  embedded?: { width: number; height: number; focused?: number; gap?: number },
) {
  const palette = themeSettings(theme);
  const dashboard = "panels" in chart;
  const panels = (
    dashboard ? chart.panels : [{ ...chart, title: undefined, subtitle: undefined }]
  ).map(prepareChartPanel);
  const metrics = dashboard ? (chart.metrics ?? []) : [];
  const cols = dashboard ? Math.min(chart.columns ?? 2, panels.length) : 1;
  const rows = Math.ceil(panels.length / cols);
  const widths = Array<number>(cols).fill(
    embedded ? Math.max(300, Math.floor(embedded.width / cols)) : cols === 1 ? 820 : 540,
  );
  const rowPadding = 160;
  const minHeight = embedded
    ? Math.max(180, Math.floor(embedded.height / rows))
    : dashboard
      ? 355
      : 410;
  const heights = Array<number>(rows).fill(minHeight);
  const families = palette["font.family"].map((name) => [name]);
  const legendFace = resolveFace(families, 400);
  const legends = panels.map((panel) => legendLabels(panel, legendFace));
  // The space that legends outside the plots need on each side of a column or row.
  const space = {
    left: Array<number>(cols).fill(0),
    right: Array<number>(cols).fill(0),
    top: Array<number>(rows).fill(0),
    bottom: Array<number>(rows).fill(0),
  };
  let tallestLegend = 0;
  for (const [i, panel] of panels.entries()) {
    const heatmap = panel.marks.find((mark) => mark.type === "heatmap");
    const names = panel.named ? panel.labels : undefined;
    const x = heatmap?.x ?? (panel.horizontal ? undefined : names);
    const y = heatmap?.y ?? (panel.horizontal ? names : undefined);
    const row = Math.floor(i / cols);
    const col = i % cols;
    const side = legendPosition(panel);
    // A legend beside or inside the plot must not be taller than the plot.
    let legendHeight = 0;
    if (side !== "top" && side !== "bottom" && side !== "none") {
      for (const label of legends[i]!) {
        // At 100 DPI the 9 pt legend needs about 52 px for its handle and padding.
        if (side === "left" || side === "right")
          space[side][col] = Math.max(space[side][col]!, 52 + label.width);
        legendHeight += label.height;
      }
    }
    tallestLegend = Math.max(tallestLegend, legendHeight);
    // Allow one line of text per named row or rotated column, plus room for axes.
    widths[col] = Math.max(widths[col]!, 150 + (x?.length ?? 0) * 21);
    const plotHeight = Math.max((y?.length ?? 0) * 22, legendHeight);
    heights[row] = Math.max(heights[row]!, rowPadding + plotHeight);
  }
  if (embedded?.focused !== undefined) {
    const panel = panels[embedded.focused];
    if (panel) panel.title = "› " + (panel.title ?? "Chart");
  }
  for (const [i, panel] of panels.entries()) {
    const side = legendPosition(panel);
    const labels = legends[i]!;
    if ((side !== "top" && side !== "bottom") || !labels.length) continue;
    const row = Math.floor(i / cols);
    // The plot is about 90 px narrower than its column. placeLegendOutside uses its real width.
    const lines = legendGrid(labels, widths[i % cols]! - 90).rows;
    const lineHeight = Math.max(...labels.map((label) => label.height));
    space[side][row] = Math.max(space[side][row]!, 2 * legendEm + lines * lineHeight);
  }
  // Grow the canvas, not the subplot ratios, to preserve the space for ticks.
  const width = widths.reduce((a, b) => a + b, 0) + legendSpace(space.left, space.right);
  const heading = (chart.title ? 36 : 0) + (chart.subtitle ? 26 : 0);
  const header = heading + (metrics.length ? 76 : 0);
  const height =
    header + heights.reduce((a, b) => a + b, 0) + legendSpace(space.top, space.bottom) + 22;
  if (width > 12_000 || height > 12_000 || width * height > 10_000_000) {
    throw new Error(
      "chart_render: too many named categories or legend entries for one image. Split the chart into smaller panels or separate images.",
    );
  }
  const figure = new Figure({ rc: palette, figsize: [width / dpi, height / dpi], dpi });
  if (chart.title)
    figure.text(0.035, 1 - 20 / height, chart.title, {
      fontsize: 17,
      fontweight: "bold",
      va: "top",
    });
  if (chart.subtitle)
    figure.text(0.035, 1 - (chart.title ? 53 : 16) / height, chart.subtitle, {
      fontsize: 11,
      color: palette["axes.labelcolor"],
      va: "top",
    });
  for (const [i, metric] of metrics.entries()) {
    const x = 0.035 + (i * 0.94) / metrics.length;
    const color = metric.color
      ? markColor(metric.color, palette["axes.prop_cycle"], i)
      : palette["text.color"];
    figure.text(x, 1 - (heading + 24) / height, metric.label, {
      fontsize: 10,
      color: palette["axes.labelcolor"],
      va: "top",
    });
    figure.text(x, 1 - (heading + 46) / height, formatter(metric)(metric.value), {
      fontsize: 16,
      color,
      fontweight: "bold",
      va: "top",
    });
  }
  // A tall legend needs its full height after tight_layout subtracts titles and ticks.
  // In that case divide the remaining space in proportion to plot heights alone.
  // A short embedded row has less than rowPadding to give, so never take more than half of it.
  const decorations = Math.min(rowPadding, minHeight / 2);
  const heightRatios =
    tallestLegend + decorations > minHeight ? heights.map((h) => h - decorations) : heights;
  const axes = figure
    .subplots(rows, cols, {
      gridspec_kw: { width_ratios: widths, height_ratios: heightRatios },
    })
    .flat();
  for (const [index, ax] of axes.entries()) {
    const panel = panels[index];
    if (!panel) ax.set_axis_off();
    else drawPanel(ax, panel, palette, widths[index % cols]! - 90);
  }
  const layout = {
    rect: [0.01, 0, 0.99, 1 - header / height],
    pad: embedded ? 0.6 : 1.5,
    w_pad: embedded?.gap ?? 2.4,
    h_pad: embedded?.gap ?? 2.4,
  };
  figure.tight_layout(layout);
  // A legend on the left narrows the plots. Place those first, because the rows of a legend
  // above or below a plot depend on the plot's final width.
  for (const sides of [["left"], ["top", "bottom"]]) {
    const pending = panels.flatMap((panel, index) => {
      const labels = legends[index]!;
      if (!labels.length || !sides.includes(legendPosition(panel))) return [];
      return [{ ax: axes[index]!, panel, labels }];
    });
    if (!pending.length) continue;
    figure.toScene();
    // A heatmap adds its colorbar to figure.axes, so a panel's index can differ from its Axes'.
    const measured = figure.meta;
    for (const { ax, panel, labels } of pending)
      placeLegendOutside(
        ax,
        panel,
        labels,
        measured[figure.axes.indexOf(ax)]!,
        palette["axes.titlepad"],
      );
    figure.tight_layout(layout);
  }
  return figure;
}

/** Rasterize the chart in memory at 150 DPI for Pi's image helper. */
export function renderChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  return layoutChart(chart, theme).toPNGSync({ scale: 1.5 });
}
