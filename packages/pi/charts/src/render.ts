import type { Theme } from "@earendil-works/pi-coding-agent";

import { categoryTicks, coordinates, decorateAxes, formatter } from "./axes.ts";
import { markColor, type Panel, type parseChart } from "./spec.ts";
import { themeSettings } from "./theme.ts";
import { allFonts } from "./vendor/mpl/fonts/all.js";
import { type Axes, Figure, registerFonts } from "./vendor/mpl/index.js";

registerFonts(...allFonts);

type Palette = ReturnType<typeof themeSettings>;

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

function drawPanel(
  ax: Axes,
  panel: Panel,
  palette: Palette,
  width: number,
  axis: ReturnType<typeof coordinates>,
) {
  const { marks, horizontal, barMode } = panel;
  const annotations: Annotation[] = [];
  const barCount = marks.filter((m) => m.type === "bar").length;
  const sums: [number[], number[]] = [[], []];
  let barIndex = 0;
  let legend = false;
  if (panel.title || panel.subtitle)
    ax.set_title([panel.title, panel.subtitle].filter(Boolean).join("\n"), { loc: "left" });
  for (const [index, mark] of marks.entries()) {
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
      annotations.push({ x: axis.position(mark.x), y: mark.y, text: mark.text, color });
      continue;
    }
    const style = {
      color,
      ...(mark.opacity !== undefined && { alpha: mark.opacity }),
      ...(mark.label && { label: mark.label }),
    };
    if (mark.label) legend = true;
    if (mark.type === "rule") {
      const options = { ...style, linestyle: mark.style ?? "dashed", linewidth: 1.3 };
      const pos = mark.x === undefined ? mark.y! : axis.position(mark.x);
      if ((mark.x !== undefined) !== !!horizontal) ax.axvline(pos, options);
      else ax.axhline(pos, options);
      continue;
    }
    if (mark.type === "histogram") {
      ax.hist(mark.x, { ...style, bins: mark.bins ?? 10 });
      continue;
    }
    const x = axis.series(mark.x, mark.y.length);
    const y = mark.y.map((value) => value ?? NaN);
    // A one-observation run has neither a line segment nor a filled area.
    // Draw only those observations as markers, without a second legend entry.
    if (mark.type === "line" || mark.type === "area") {
      const isolated: number[] = [];
      for (let i = 0; i < y.length; i++) {
        if (Number.isFinite(y[i]) && !Number.isFinite(y[i - 1]) && !Number.isFinite(y[i + 1]))
          isolated.push(i);
      }
      if (isolated.length) {
        ax.scatter(
          isolated.map((i) => x[i]!),
          isolated.map((i) => y[i]!),
          {
            color,
            ...(mark.opacity !== undefined && { alpha: mark.opacity }),
          },
        );
      }
    }
    switch (mark.type) {
      case "line":
        ax.plot(x, y, style);
        break;
      case "point":
        ax.scatter(x, y, style);
        break;
      case "area":
        ax.fill_between(x, y, 0, { alpha: 0.25, ...style });
        break;
      case "bar": {
        const stacked = barMode === "stack";
        const width = stacked ? 0.8 : 0.8 / barCount;
        const centers = stacked ? x : x.map((i) => i + (barIndex - (barCount - 1) / 2) * width);
        const baseline = stacked
          ? y.map((value, i) => {
              const stack = sums[value < 0 ? 0 : 1];
              const start = stack[i] ?? 0;
              stack[i] = start + value;
              return start;
            })
          : 0;
        if (horizontal) ax.barh(centers, y, { ...style, height: width, left: baseline });
        else ax.bar(centers, y, { ...style, width, bottom: baseline });
        barIndex++;
      }
    }
  }
  drawAnnotations(ax, annotations);
  decorateAxes(ax, panel, axis, width);
  if (legend) ax.legend({ loc: "best", fontsize: 9 });
}

/** Place marks, labels and metrics on the same figure for single charts and dashboards. */
export function layoutChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  const palette = themeSettings(theme);
  const dashboard = "panels" in chart;
  const panels = dashboard ? chart.panels : [chart];
  const metrics = dashboard ? (chart.metrics ?? []) : [];
  const cols = dashboard ? Math.min(chart.columns ?? 2, panels.length) : 1;
  const rows = Math.ceil(panels.length / cols);
  const domains = panels.map(coordinates);
  const widths = Array<number>(cols).fill(cols === 1 ? 820 : 540);
  const heights = Array<number>(rows).fill(dashboard ? 355 : 410);
  for (const [i, panel] of panels.entries()) {
    const domain = domains[i]!;
    const heatmap = panel.marks.find((mark) => mark.type === "heatmap");
    const names = domain.named ? domain.labels : undefined;
    const x = heatmap?.x ?? (panel.horizontal ? undefined : names);
    const y = heatmap?.y ?? (panel.horizontal ? names : undefined);
    const row = Math.floor(i / cols);
    const col = i % cols;
    // Allow one line of text per named row or rotated column, plus room for axes.
    widths[col] = Math.max(widths[col]!, 150 + (x?.length ?? 0) * 21);
    heights[row] = Math.max(heights[row]!, 160 + (y?.length ?? 0) * 22);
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
    else
      drawPanel(
        ax,
        dashboard ? panel : { ...panel, title: undefined, subtitle: undefined },
        palette,
        widths[index % cols]! - 90,
        domains[index]!,
      );
  }
  figure.tight_layout({
    rect: [0.01, 0, 0.99, 1 - header / height],
    pad: 1.5,
    w_pad: 2.4,
    h_pad: 2.4,
  });
  return figure;
}

/** Rasterize the chart in memory at 150 DPI for Pi's image helper. */
export function renderChart(chart: ReturnType<typeof parseChart>, theme?: Theme) {
  return layoutChart(chart, theme).toPNGSync({ scale: 1.5 });
}
