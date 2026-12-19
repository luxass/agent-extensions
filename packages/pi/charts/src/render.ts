import type { Theme } from "@earendil-works/pi-coding-agent";

import { calendarAxis, categoryTicks, decorateAxes, formatter, prepareChartPanel } from "./axes.ts";
import { markColor, type parseChart } from "./spec.ts";
import { themeSettings } from "./theme.ts";
import { allFonts } from "./vendor/mpl/fonts/all.js";
import { type Axes, Figure, registerFonts } from "./vendor/mpl/index.js";

registerFonts(...allFonts);

type Palette = ReturnType<typeof themeSettings>;
type PreparedPanel = ReturnType<typeof prepareChartPanel>;

type Annotation = { x: number; y: number; text: string; color: string };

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
    if (mark.type === "interval") {
      const y = mark.end.map((end, i) => end - mark.start[i]!);
      return { ...mark, y, thickness: 0.8, baseline: mark.start };
    }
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
  if (panel.title || panel.subtitle)
    ax.set_title([panel.title, panel.subtitle].filter(Boolean).join("\n"), { loc: "left" });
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
    if (mark.type === "bar" || mark.type === "interval") {
      if (horizontal) ax.barh(x, y, { ...style, height: mark.thickness, left: mark.baseline });
      else ax.bar(x, y, { ...style, width: mark.thickness, bottom: mark.baseline });
      if (mark.type === "interval") {
        // mpl can snap a limit to a nearby baseline and clip a short interval.
        const [left, right, bottom, top] = ax.axis();
        if (horizontal) ax.set_xlim(Math.min(left, ...mark.start), Math.max(right, ...mark.end));
        else ax.set_ylim(Math.min(bottom, ...mark.start), Math.max(top, ...mark.end));
      }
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
  ax.legend({ loc: "best", fontsize: 9 });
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
  const heights = Array<number>(rows).fill(
    embedded ? Math.max(180, Math.floor(embedded.height / rows)) : dashboard ? 355 : 410,
  );
  for (const [i, panel] of panels.entries()) {
    const heatmap = panel.marks.find((mark) => mark.type === "heatmap");
    const names = panel.named ? panel.labels : undefined;
    const x = heatmap?.x ?? (panel.horizontal ? undefined : names);
    const y = heatmap?.y ?? (panel.horizontal ? names : undefined);
    const row = Math.floor(i / cols);
    const col = i % cols;
    // Allow one line of text per named row or rotated column, plus room for axes.
    widths[col] = Math.max(widths[col]!, 150 + (x?.length ?? 0) * 21);
    heights[row] = Math.max(heights[row]!, 160 + (y?.length ?? 0) * 22);
  }
  if (embedded?.focused !== undefined) {
    const panel = panels[embedded.focused];
    if (panel) panel.title = "› " + (panel.title ?? "Chart");
  }
  const width = widths.reduce((a, b) => a + b, 0);
  const heading = (chart.title ? 36 : 0) + (chart.subtitle ? 26 : 0);
  const header = heading + (metrics.length ? 76 : 0);
  const height = header + heights.reduce((a, b) => a + b, 0) + 22;
  if (width > 12_000 || height > 12_000 || width * height > 10_000_000) {
    throw new Error(
      "chart_render: too many named categories for one image. Split the chart into smaller panels or separate images.",
    );
  }
  const figure = new Figure({ rc: palette, figsize: [width / 100, height / 100], dpi: 100 });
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
  const axes = figure
    .subplots(rows, cols, {
      gridspec_kw: { width_ratios: widths, height_ratios: heights },
    })
    .flat();
  for (const [index, ax] of axes.entries()) {
    const panel = panels[index];
    if (!panel) ax.set_axis_off();
    else drawPanel(ax, panel, palette, widths[index % cols]! - 90);
  }
  figure.tight_layout({
    rect: [0.01, 0, 0.99, 1 - header / height],
    pad: embedded ? 0.6 : 1.5,
    w_pad: embedded?.gap ?? 2.4,
    h_pad: embedded?.gap ?? 2.4,
  });
  return figure;
}

/** Rasterize the chart in memory at 150 DPI for Pi's image helper. */
export function renderChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  return layoutChart(chart, theme).toPNGSync({ scale: 1.5 });
}
