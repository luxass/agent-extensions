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
const imagePixelLimit = 10_000_000;
// Sizes of the chart title, the chart subtitle and the metric labels, in points.
const titleFontSize = 17;
const subtitleFontSize = 11;
const metricFontSize = 10;

type Palette = ReturnType<typeof themeSettings>;
type PreparedPanel = ReturnType<typeof prepareChartPanel>;

type Annotation = { x: number; y: number; text: string; color: string };
type LegendLabel = { width: number; height: number };
type AxesMeasurement = Figure["meta"][number];
/** A legend that layoutChart places beside its plot after mpl has laid out the plot. */
type MeasuredLegend = {
  ax: Axes;
  panel: PreparedPanel;
  labels: LegendLabel[];
  /** The distance to the plot in multiples of legendEm, or -1 before the first placement. */
  pad: number;
  columns: number;
};
/** A label beside a slice of a pie: its anchor in data units, its alignment and its size in px. */
type PieLabel = { x: number; y: number; ha: string; width: number; height: number };
/** Pixels that a layout lacks: for the whole image, and for the plots of one column or row. */
type MissingRoom = { width: number; height: number; columns: number[]; rows: number[] };

const legendPosition = (panel: PreparedPanel) => panel.legend ?? "right";
// These sides hold ticks, axis labels and the title. mpl reports their sizes only after a
// layout, so layoutChart places these legends in a second step.
const measuredLegendSides = new Set(["left", "top", "bottom"]);

/**
 * Sizes of the legend entries in the order that mpl lists them: bars come after all other marks.
 * mpl skips marks without a label and hidden "_" labels.
 */
function legendLabels(panel: PreparedPanel, face: ReturnType<typeof resolveFace>) {
  const sizes = (bars: boolean) =>
    panel.marks.flatMap((mark): LegendLabel[] => {
      if ((mark.type === "bar") !== bars) return [];
      if (!("label" in mark) || !mark.label || mark.label.startsWith("_")) return [];
      const label = measure(mark.label, legendFontSize, dpi, face);
      return [{ width: Math.ceil(label.width), height: label.height }];
    });
  return [...sizes(false), ...sizes(true)];
}

/** The height of one legend entry with about 7 px to the next one. */
const legendRow = (label: LegendLabel) => Math.ceil(label.height) + 7;

/** Use the most columns that fit the plot's width, but never more than `most`. */
function legendGrid(labels: LegendLabel[], available: number, most = labels.length) {
  for (let columns = Math.min(most, labels.length); columns > 1; columns--) {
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

/**
 * Put a legend to the left, above or below its plot, clear of what `bare` measured there
 * without the legend. A legend only moves away from the plot and only loses columns, so that
 * repeated placement settles. Returns false when the legend already has its place.
 */
function placeLegendOutside(
  legend: MeasuredLegend,
  bare: AxesMeasurement,
  offsetHeight: (text: string) => number,
  titlePad: number,
) {
  const { ax, panel, labels } = legend;
  const position = legendPosition(panel);
  const { box } = bare.frame;
  let pad: number;
  let grid = { columns: 1, rows: labels.length };
  if (position === "left") pad = (box.x0 - bare.tight.x0) / legendEm + 1;
  else {
    grid = legendGrid(labels, box.x1 - box.x0, legend.columns);
    if (position === "bottom") pad = (bare.tight.y1 - box.yBot) / legendEm + 0.3;
    // mpl writes an offset such as "1e9" above the top left corner of the plot.
    else pad = bare.y.offset ? offsetHeight(bare.y.offset) / legendEm : 0;
  }
  pad = Math.max(pad, legend.pad);
  // Ignore changes below half a pixel.
  if (pad - legend.pad < 0.04 && grid.columns === legend.columns) return false;
  legend.pad = pad;
  legend.columns = grid.columns;

  // borderaxespad moves the legend away from its anchor on the plot's edge.
  const options = { borderaxespad: pad, ncols: grid.columns, fontsize: legendFontSize };
  if (position === "left") ax.legend({ ...options, loc: "center right", bbox_to_anchor: [0, 0.5] });
  else if (position === "bottom")
    ax.legend({ ...options, loc: "upper center", bbox_to_anchor: [0.5, 0] });
  else {
    ax.legend({ ...options, loc: "lower center", bbox_to_anchor: [0.5, 1] });
    // Borders take 0.8 em. mpl leaves 0.5 em between two rows.
    const text = Math.max(...labels.map((label) => label.height));
    const height = (pad + 0.3 + 0.5 * grid.rows) * legendEm + grid.rows * text;
    // The title pad is in points. Keep the title above the legend.
    drawTitle(ax, panel, titlePad + (height * 72) / dpi);
  }
  return true;
}

/** tight_layout warns and changes nothing when the plots would have no room left. */
function tightLayout(figure: Figure, layout: Record<string, unknown>) {
  const before = figure.subplotpars;
  figure.tight_layout(layout);
  return figure.subplotpars !== before;
}

/** Place the legends that depend on the layout until the layout stops moving them. */
function placeMeasuredLegends(
  figure: Figure,
  legends: MeasuredLegend[],
  layout: Record<string, unknown>,
  offsetHeight: (text: string) => number,
  titlePad: number,
) {
  // A placed legend resizes its plot, which can change the ticks that the legend must clear.
  for (let round = 0; round < 4; round++) {
    const shown = legends.map(({ ax }) => ax.legendSpec);
    for (const { ax } of legends) ax.legendSpec = { kind: "off" };
    figure.toScene();
    const bare = figure.meta;
    for (const [index, { ax }] of legends.entries()) ax.legendSpec = shown[index]!;
    let moved = false;
    for (const legend of legends) {
      // A heatmap adds its colorbar to figure.axes, so a panel's index can differ from its Axes'.
      const measured = bare[figure.axes.indexOf(legend.ax)]!;
      if (placeLegendOutside(legend, measured, offsetHeight, titlePad)) moved = true;
    }
    if (!moved) return;
    figure.tight_layout(layout);
  }
}

// mpl draws a pie with radius 1 inside these limits on both axes.
const pieLimit = 1.25;
// A pie keeps at least this radius in px when its labels need the room. The image grows instead.
const minPieRadius = 56;
// The px between a label and the edge of the plot.
const pieLabelPad = 4;

/**
 * The data limits that hold a pie and its labels when one data unit is `scale` px.
 * mpl leaves text beside a plot out of the plot's size, so its layout cannot keep labels
 * inside the image or away from the next panel. Inside the limits they are part of the plot.
 */
function pieLimits(labels: PieLabel[], scale: number, pad = pieLabelPad) {
  let [left, right, bottom, top] = [-pieLimit, pieLimit, -pieLimit, pieLimit];
  for (const label of labels) {
    const width = (label.width + pad) / scale;
    const height = (label.height + pad) / scale;
    // mpl aligns a label on the side that faces the pie and centers it on its line.
    const from = label.ha === "left" ? 0 : label.ha === "right" ? -width : -width / 2;
    left = Math.min(left, label.x + from);
    right = Math.max(right, label.x + from + width);
    bottom = Math.min(bottom, label.y - height / 2);
    top = Math.max(top, label.y + height / 2);
  }
  return {
    left,
    right,
    bottom,
    top,
    width: (right - left) * scale,
    height: (top - bottom) * scale,
  };
}

/** The largest scale, in px per data unit, at which a pie and its labels fit the given px. */
function pieScale(labels: PieLabel[], width: number, height: number) {
  const fits = (scale: number) => {
    const limits = pieLimits(labels, scale);
    return limits.width <= width && limits.height <= height;
  };
  let high = Math.min(width, height) / (2 * pieLimit);
  if (fits(high)) return high;
  let low = minPieRadius;
  // missingRoom asks for the room that a pie at its smallest radius lacks.
  if (high <= low || !fits(low)) return Math.min(low, high);
  // Labels keep their size, so a smaller pie leaves them more room. Halve the range to 0.01 px.
  while (high - low > 0.01) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * Set the limits of each pie so that its plot holds the labels and fills its share of the image.
 * A plot that is smaller than its share lets tight_layout move the next panel into the rest,
 * and that panel then stays there when the pie changes.
 */
function fitPieLabels(
  figure: Figure,
  axes: Axes[],
  pies: (PieLabel[] | undefined)[],
  layout: Record<string, unknown>,
) {
  const width = figure.widthIn * figure.dpi;
  const height = figure.heightIn * figure.dpi;
  // New limits change what tight_layout measures, and with it the share of each plot.
  for (let round = 0; round < 8; round++) {
    let changed = false;
    for (const [index, labels] of pies.entries()) {
      if (!labels) continue;
      const ax = axes[index]!;
      const [x0, y0, x1, y1] = ax.position;
      const share = { width: (x1 - x0) * width, height: (y1 - y0) * height };
      const scale = pieScale(labels, share.width, share.height);
      const limits = pieLimits(labels, scale);
      // Center the pie and its labels in the room that they do not need.
      const beside = Math.max(0, share.width - limits.width) / 2 / scale;
      const above = Math.max(0, share.height - limits.height) / 2 / scale;
      const next = [
        limits.left - beside,
        limits.right + beside,
        limits.bottom - above,
        limits.top + above,
      ];
      // Ignore changes below about a pixel.
      const now = ax.axis();
      if (next.every((limit, i) => Math.abs(limit - now[i]!) * scale < 1)) continue;
      ax.set_xlim(next[0], next[1]);
      ax.set_ylim(next[2], next[3]);
      changed = true;
    }
    if (!changed) return;
    figure.tight_layout(layout);
  }
}

// tight_layout gives every gap between two columns or rows the size of the largest one.
// The space before the first and after the last becomes a margin of the image.
function legendSpace(before: number[], after: number[]) {
  let gap = 0;
  for (let i = 1; i < before.length; i++) gap = Math.max(gap, after[i - 1]! + before[i]!);
  return before[0]! + gap * (before.length - 1) + after.at(-1)!;
}

// Allow 2 px, less than the margin that tight_layout keeps around the plots.
const enough = (px: number) => px <= 2;
// New room around the plots also changes the ticks, so ask for a little more of it.
const more = (px: number) => (px > 0 ? px * 1.2 + 2 : 0);

/**
 * Measure the room that a layout still lacks. tight_layout gives up when the ticks, labels
 * and legends need more than the image has. It also cannot keep a plot as large as the legend
 * that lies along it. Returns undefined when everything fits.
 */
function missingRoom(
  figure: Figure,
  axes: Axes[],
  panels: PreparedPanel[],
  pies: (PieLabel[] | undefined)[],
  cols: number,
  header: number,
): MissingRoom | undefined {
  const { width, height } = figure.toScene();
  const rows = Math.ceil(panels.length / cols);
  const columns = Array<number>(cols).fill(0);
  const plotRows = Array<number>(rows).fill(0);
  // How far the content reaches over each edge of the image, and into the next panel.
  let [left, right, top, bottom, beside, below] = [0, 0, 0, 0, 0, 0];
  for (const { tight } of figure.meta) {
    left = Math.max(left, -tight.x0);
    right = Math.max(right, tight.x1 - width);
    top = Math.max(top, header - tight.y0);
    bottom = Math.max(bottom, tight.y1 - height);
  }
  const measured = panels.map((_, index) => figure.meta[figure.axes.indexOf(axes[index]!)]!);
  for (const [index, { frame, legend, tight }] of measured.entries()) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const next = col < cols - 1 ? measured[index + 1] : undefined;
    if (next) beside = Math.max(beside, tight.x1 - next.tight.x0);
    const under = measured[index + cols];
    if (under) below = Math.max(below, tight.y1 - under.tight.y0);
    const { box } = frame;
    const labels = pies[index];
    if (labels) {
      // A pie at its smallest radius cannot make room for its labels. Its plot must grow.
      const scale = (box.x1 - box.x0) / (frame.xlim[1] - frame.xlim[0]);
      const limits = pieLimits(labels, scale, 0);
      columns[col] = Math.max(columns[col]!, limits.width - (box.x1 - box.x0));
      plotRows[row] = Math.max(plotRows[row]!, limits.height - (box.yBot - box.yTop));
    }
    if (legend.kind !== "some") continue;
    const side = legendPosition(panels[index]!);
    const wider = legend.value.x1 - legend.value.x0 - (box.x1 - box.x0);
    const taller = legend.value.bottom - legend.value.top - (box.yBot - box.yTop);
    // A legend above or below a plot is as wide as the plot at most. One beside it is as tall
    // at most. One inside it is neither wider nor taller.
    if (side !== "left" && side !== "right") columns[col] = Math.max(columns[col]!, wider);
    if (side !== "top" && side !== "bottom") plotRows[row] = Math.max(plotRows[row]!, taller);
  }
  // A legend that is larger than its plot also reaches into the next panel or over the edge.
  // Enlarge the plot first, and count the rest once that is done.
  const room = {
    width: columns.every(enough) ? left + right + beside * (cols - 1) : 0,
    height: plotRows.every(enough) ? top + bottom + below * (rows - 1) : 0,
    columns,
    rows: plotRows,
  };
  const lacking = ![room.width, room.height, ...columns, ...plotRows].every(enough);
  return lacking ? room : undefined;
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

/** Draw the marks of one panel. Returns the labels beside the slices of a pie. */
function drawPanel(
  ax: Axes,
  panel: PreparedPanel,
  palette: Palette,
  width: number,
): PieLabel[] | undefined {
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
      const face = resolveFace(
        palette["font.family"].map((name) => [name]),
        400,
      );
      return pie.texts.map(({ x, y, ha, text, sizePt }) => {
        const { width, height } = measure(text, sizePt, dpi, face);
        return { x, y, ha, width, height };
      });
    }
    if (mark.type === "heatmap") {
      ax.grid(false);
      const heat = ax.imshow(mark.values, { aspect: "auto" });
      ax.fig.colorbar(heat);
      if (mark.x) categoryTicks(ax, mark.x, false, width);
      if (mark.y) categoryTicks(ax, mark.y, true, width);
      return undefined;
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
  return undefined;
}

/** The height that the lines after the first add to text above the plots. */
function extraLines(
  text: string | undefined,
  fontSize: number,
  face: ReturnType<typeof resolveFace>,
) {
  if (!text?.includes("\n")) return 0;
  return measure(text, fontSize, dpi, face).height - measure("x", fontSize, dpi, face).height;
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
  const rowPadding = 160;
  const minHeight = embedded
    ? Math.max(180, Math.floor(embedded.height / rows))
    : dashboard
      ? 355
      : 410;
  const families = palette["font.family"].map((name) => [name]);
  const legendFace = resolveFace(families, 400);
  const legends = panels.map((panel) => legendLabels(panel, legendFace));
  if (embedded?.focused !== undefined) {
    const panel = panels[embedded.focused];
    if (panel) panel.title = "› " + (panel.title ?? "Chart");
  }
  // The header has room for one line of each text. A line break adds the height of a line.
  // The subtitle and the metric labels use the same regular face as the legends.
  const titleFace = resolveFace(families, 700);
  const titleHeight = chart.title ? 36 + extraLines(chart.title, titleFontSize, titleFace) : 0;
  const subtitleLines = extraLines(chart.subtitle, subtitleFontSize, legendFace);
  const heading = titleHeight + (chart.subtitle ? 26 + subtitleLines : 0);
  const metricLines = Math.max(
    0,
    ...metrics.map((metric) => extraLines(metric.label, metricFontSize, legendFace)),
  );
  const text = heading + (metrics.length ? 76 + metricLines : 0);
  // tight_layout keeps this padding around the plots, in multiples of mpl's 10 pt font size.
  const pad = embedded ? 0.6 : 1.5;
  // The sizes above count on the padding of a standalone image to clear the last line.
  const header = text ? text + ((1.5 - pad) * 10 * dpi) / 72 : 0;

  /** Draw the chart on an image that has `room` more than the sizes estimated from the spec. */
  function draw(room: MissingRoom) {
    const widths = Array<number>(cols).fill(
      embedded ? Math.max(300, Math.floor(embedded.width / cols)) : cols === 1 ? 820 : 540,
    );
    const heights = Array<number>(rows).fill(minHeight);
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
          legendHeight += legendRow(label);
        }
      }
      tallestLegend = Math.max(tallestLegend, legendHeight);
      // Allow one line of text per named row or rotated column, plus room for axes.
      widths[col] = Math.max(widths[col]!, 150 + (x?.length ?? 0) * 21);
      const plotHeight = Math.max((y?.length ?? 0) * 22, legendHeight);
      heights[row] = Math.max(heights[row]!, rowPadding + plotHeight);
    }
    for (const [col, px] of room.columns.entries()) widths[col]! += Math.ceil(px);
    for (const [row, px] of room.rows.entries()) heights[row]! += Math.ceil(px);
    for (const [i, panel] of panels.entries()) {
      const side = legendPosition(panel);
      const labels = legends[i]!;
      if ((side !== "top" && side !== "bottom") || !labels.length) continue;
      const row = Math.floor(i / cols);
      // The plot is about 90 px narrower than its column. placeLegendOutside uses its real width.
      const lines = legendGrid(labels, widths[i % cols]! - 90).rows;
      const lineHeight = Math.max(...labels.map(legendRow));
      space[side][row] = Math.max(space[side][row]!, 2 * legendEm + lines * lineHeight);
    }
    const height =
      header +
      heights.reduce((a, b) => a + b, 0) +
      legendSpace(space.top, space.bottom) +
      Math.ceil(room.height) +
      22;
    // Grow the canvas, not the subplot ratios, to preserve the space for ticks.
    const beside = legendSpace(space.left, space.right) + Math.ceil(room.width);
    const plots = widths.reduce((a, b) => a + b, 0);
    // A legend must not make a chart too large that fits without one. Narrow the plots instead.
    const fitting = Math.floor(imagePixelLimit / height) - beside;
    if (beside > 0 && plots > fitting && fitting >= 300 * cols)
      for (const col of widths.keys()) widths[col] = Math.floor((widths[col]! * fitting) / plots);
    const width = widths.reduce((a, b) => a + b, 0) + beside;
    if (width > 12_000 || height > 12_000 || width * height > imagePixelLimit) return undefined;
    const figure = new Figure({ rc: palette, figsize: [width / dpi, height / dpi], dpi });
    if (chart.title)
      figure.text(0.035, 1 - 20 / height, chart.title, {
        fontsize: titleFontSize,
        fontweight: "bold",
        va: "top",
      });
    if (chart.subtitle)
      figure.text(0.035, 1 - (chart.title ? 17 + titleHeight : 16) / height, chart.subtitle, {
        fontsize: subtitleFontSize,
        color: palette["axes.labelcolor"],
        va: "top",
      });
    for (const [i, metric] of metrics.entries()) {
      const x = 0.035 + (i * 0.94) / metrics.length;
      const color = metric.color
        ? markColor(metric.color, palette["axes.prop_cycle"], i)
        : palette["text.color"];
      figure.text(x, 1 - (heading + 24) / height, metric.label, {
        fontsize: metricFontSize,
        color: palette["axes.labelcolor"],
        va: "top",
      });
      figure.text(x, 1 - (heading + 46 + metricLines) / height, formatter(metric)(metric.value), {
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
    const tall = tallestLegend + decorations > minHeight || room.rows.some((px) => px > 0);
    const heightRatios = tall ? heights.map((h) => h - decorations) : heights;
    const axes = figure
      .subplots(rows, cols, {
        gridspec_kw: { width_ratios: widths, height_ratios: heightRatios },
      })
      .flat();
    const pies = axes.map((ax, index) => {
      const panel = panels[index];
      if (panel) return drawPanel(ax, panel, palette, widths[index % cols]! - 90);
      ax.set_axis_off();
      return undefined;
    });
    const layout = {
      rect: [0.01, 0, 0.99, 1 - header / height],
      pad,
      w_pad: embedded?.gap ?? 2.4,
      h_pad: embedded?.gap ?? 2.4,
    };
    const fitted = tightLayout(figure, layout);
    fitPieLabels(figure, axes, pies, layout);
    return { figure, axes, pies, layout, fitted };
  }

  let room: MissingRoom = {
    width: 0,
    height: 0,
    columns: Array<number>(cols).fill(0),
    rows: Array<number>(rows).fill(0),
  };
  let allowed = room;
  // The sizes above are estimates. Measure the result and give it the room that it lacks.
  for (let attempt = 0; ; attempt++) {
    const grown = draw(room);
    if (grown) allowed = room;
    else if (attempt === 0) {
      throw new Error(
        "chart_render: too many named categories or legend entries for one image. Split the chart into smaller panels or separate images.",
      );
    }
    // When the image cannot grow further, finish with the largest size within the limit.
    const last = !grown || attempt === 5;
    const { figure, axes, pies, layout, fitted } = grown ?? draw(allowed)!;
    const measured = () => missingRoom(figure, axes, panels, pies, cols, header);
    const lacking = () => {
      if (!measured()) return undefined;
      // tight_layout measures the ticks before it resizes the plots. A second pass corrects
      // the result when the new size changed the ticks.
      figure.tight_layout(layout);
      return measured();
    };
    const pending = panels.flatMap((panel, index): MeasuredLegend[] => {
      const labels = legends[index]!;
      if (!labels.length || !measuredLegendSides.has(legendPosition(panel))) return [];
      return [{ ax: axes[index]!, panel, labels, pad: -1, columns: labels.length }];
    });
    let missing = lacking();
    // A legend placed on a layout that failed lands far outside the image. Wait for a layout
    // that fits, unless this is the last one.
    if (pending.length && (fitted || last)) {
      const { ytick, offsetTextPadPt } = figure.theme;
      const offsetHeight = (text: string) =>
        measure(text, ytick.labelSizePt, dpi, legendFace).height + (offsetTextPadPt * dpi) / 72;
      placeMeasuredLegends(figure, pending, layout, offsetHeight, palette["axes.titlepad"]);
      // The legends changed the share of each plot.
      fitPieLabels(figure, axes, pies, layout);
      missing = lacking();
    }
    if (!missing || last) return figure;
    // A plot that is smaller than its legend already shrank to make room for that legend,
    // so its share is not enlarged like the room around the plots.
    room = {
      width: room.width + more(missing.width),
      height: room.height + more(missing.height),
      columns: room.columns.map((px, col) => px + Math.max(0, missing.columns[col]!)),
      rows: room.rows.map((px, row) => px + Math.max(0, missing.rows[row]!)),
    };
  }
}

/** Rasterize the chart in memory at 150 DPI for Pi's image helper. */
export function renderChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  return layoutChart(chart, theme).toPNGSync({ scale: 1.5 });
}
