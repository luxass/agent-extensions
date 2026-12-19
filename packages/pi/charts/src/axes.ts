import { type Axis, dateValue, isSeries, type Panel, type Series } from "./spec.ts";
import { autoTicks } from "./vendor/mpl/core/ticker.js";
import {
  AutoDateLocator,
  type Axes,
  ConciseDateFormatter,
  DateFormatter,
  DayLocator,
} from "./vendor/mpl/index.js";

const msPerDay = 86_400_000;

function numberFormat(options: Intl.NumberFormatOptions) {
  const numbers = new Intl.NumberFormat("en-US", options);
  return (value: number) => numbers.format(value);
}

/** Formatting runs in Node, not the codemode sandbox, so agents do not need Intl. */
export function formatter({ format, currency = "USD" }: Axis) {
  switch (format) {
    case "date":
      return (ms: number) =>
        new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "medium" });
    case "time":
      return (ms: number) =>
        new Date(ms).toISOString().slice(11, ms % 1000 ? 23 : ms % 60_000 ? 19 : 16);
    case "duration":
      return (seconds: number) => {
        if (Math.abs(seconds) >= 3600) return `${Number((seconds / 3600).toPrecision(4))} h`;
        if (Math.abs(seconds) >= 60) return `${Number((seconds / 60).toPrecision(4))} min`;
        return `${Number(seconds.toPrecision(4))} s`;
      };
    case "bytes":
      return (value: number) => {
        const index = Math.min(
          5,
          Math.floor(Math.log(Math.max(1, Math.abs(value))) / Math.log(1024)),
        );
        return `${Number((value / 1024 ** index).toPrecision(4))} ${["B", "KiB", "MiB", "GiB", "TiB", "PiB"][index]}`;
      };
    case "milliseconds":
      return (value: number) => `${value} ms`;
    case "currency":
      return numberFormat({ style: "currency", currency, maximumFractionDigits: 20 });
    case "integer":
      return numberFormat({ maximumFractionDigits: 0 });
    case "percent":
      return numberFormat({ style: "percent", maximumSignificantDigits: 17 });
    case "compact":
      return numberFormat({ notation: "compact", maximumSignificantDigits: 3 });
    default:
      return numberFormat({ maximumSignificantDigits: 17 });
  }
}

// A compact unit is useful only while the labels still distinguish the values.
function numericLabels(values: number[], axis: Axis) {
  const labels = values.map(formatter(axis));
  if (new Set(labels).size === new Set(values).size) return labels;
  if (axis.format === "bytes") return values.map((value) => `${value} B`);
  if (axis.format === "duration") return values.map((value) => `${value} s`);
  return values.map(formatter({ format: "number" }));
}

// Bars and intervals use equal spacing even for dates or numeric identifiers.
function categoryLabels(values: number[] | string[], axis?: Axis) {
  if (!axis?.format || (axis.format === "integer" && values.every(Number.isInteger)))
    return values.map(String);
  if (axis.format !== "date" && axis.format !== "time")
    return numericLabels(values.map(Number), axis);
  const dates = values.map((value) => dateValue(String(value)));
  const labels = dates.map(formatter(axis));
  if (axis.format === "date" && new Set(labels).size === new Set(dates).size) return labels;
  const days = dates.map((ms) => new Date(ms).toISOString().slice(0, 10));
  if (axis.format === "time" && new Set(days).size === 1) return labels;
  const time = formatter({ format: "time" });
  return dates.map((ms, i) => `${days[i]} ${time(ms)}`);
}

function seriesIndices(mark: Series) {
  return (mark.type === "interval" ? mark.start : mark.y).map((_, i) => i);
}

/** Resolve shared x values, categories and UTC days before drawing any marks. */
export function prepareChartPanel(panel: Panel) {
  const first = panel.marks.find(isSeries);
  const values = first?.x ?? panel.x;
  const format = panel.xAxis?.format;
  const dates = format === "date" || format === "time";
  const bars = panel.marks.some((mark) => mark.type === "bar" || mark.type === "interval");
  const categorical = bars || (!dates && typeof values?.[0] === "string");
  const categories = categorical ? (values ?? (first && seriesIndices(first))) : undefined;
  let min = Infinity;
  let max = -Infinity;

  function position(value: string | number) {
    if (categories) return categories.findIndex((item) => item === value);
    if (typeof value === "number") return value;
    // Use the same mpl units for series, rules, text and limits, including missing endpoints.
    const days = dateValue(value) / msPerDay;
    min = Math.min(min, days);
    max = Math.max(max, days);
    return days;
  }
  const marks = panel.marks.map((mark) => {
    if (isSeries(mark)) {
      const xs = mark.x ?? panel.x;
      const x = categories || !xs ? seriesIndices(mark) : xs.map(position);
      return { ...mark, x };
    }
    if (mark.type === "text") return { ...mark, x: position(mark.x) };
    if (mark.type === "rule" && mark.x !== undefined) return { ...mark, x: position(mark.x) };
    return mark;
  });
  return {
    ...panel,
    marks,
    labels: categories && categoryLabels(categories, panel.xAxis),
    named: !!values && !dates && categorical,
    calendar: Number.isFinite(min) ? { min, max } : undefined,
  };
}

// Allow roughly eight pixels per character at the default tick font size.
function crowded(labels: string[], width: number) {
  return labels.some((label) => label.length * 8 > width / labels.length);
}

/** Retain named categories. Only thin ticks on an ordinal or calendar scale. */
export function categoryTicks(
  ax: Axes,
  labels: string[],
  vertical: boolean,
  width: number,
  named = true,
) {
  const rotate = !vertical && crowded(labels, width);
  const count = vertical ? 15 : Math.max(2, Math.floor(width / (rotate ? 52 : 35)));
  const step = named ? 1 : Math.ceil(labels.length / count);
  const ticks = labels.map((_, i) => i).filter((i) => i % step === 0);
  const visible = ticks.map((index) => labels[index]!);
  if (vertical) ax.set_yticks(ticks, visible);
  else
    ax.set_xticks(
      ticks,
      visible,
      rotate ? { rotation: width / visible.length < 45 ? 90 : 35, ha: "right" } : {},
    );
}

/** Tell mpl about the calendar even when the only marks are text annotations. */
export function calendarAxis(ax: Axes, panel: ReturnType<typeof prepareChartPanel>, width: number) {
  if (!panel.calendar || !panel.xAxis) return;
  ax.xaxis.units = { kind: "datetime" };
  const { min, max } = panel.calendar;
  const span = max - min;
  const date = panel.xAxis.format === "date";
  if (span === 0) {
    // mpl otherwise gives a single observation a four-year window.
    const pad = date ? 1 : 1 / 24;
    ax.set_xlim(min - pad, max + pad);
    ax.set_xticks([min], [formatter(panel.xAxis)(Math.round(min * msPerDay))]);
    return;
  }
  ax.set_xlim(min - span * 0.05, max + span * 0.05);
  // Use daily ticks instead of hours if the range contains at least two midnights.
  const daily = date && span < 5 && Math.floor(max) > Math.ceil(min);
  const locator = daily ? new DayLocator() : new AutoDateLocator();
  const concise = new ConciseDateFormatter(locator);
  ax.xaxis.set_major_locator(locator);
  ax.xaxis.set_major_formatter(daily ? new DateFormatter("%b %d, %Y") : concise);

  const ticks = ax.get_xticklabels();
  const labels = ticks.map((tick) => tick.get_text());
  if (!crowded(labels, width)) return;
  if (daily) {
    ax.xaxis.set_major_formatter(concise);
  } else {
    for (const tick of ticks) tick.set({ rotation: 45, ha: "right" });
  }
}

/** Apply logical x/y labels after orientation and leave unformatted ticks to mpl. */
export function decorateAxes(ax: Axes, panel: ReturnType<typeof prepareChartPanel>, width: number) {
  const flip = !!panel.horizontal;
  if (flip) {
    ax.invert_yaxis();
    ax.grid(false);
    ax.grid(true, { axis: "x" });
  }
  if (panel.labels) categoryTicks(ax, panel.labels, flip, width, panel.named);

  function decorate(axis: Axis | undefined, vertical: boolean, categories = false) {
    if (!axis) return;
    if (axis.label) {
      if (vertical) ax.set_ylabel(axis.label);
      else ax.set_xlabel(axis.label);
    }
    if (categories || !axis.format || axis.format === "date" || axis.format === "time") return;
    const [left, right, bottom, top] = ax.axis();
    const [min, max] = vertical ? [bottom, top] : [left, right];
    const ticks = autoTicks(min, max, vertical ? 6 : 5).filter(
      (tick) => tick >= min && tick <= max && (axis.format !== "integer" || Number.isInteger(tick)),
    );
    if (!ticks.length) return;
    // Round only the floating-point noise in regular tick spacing, never the source data.
    const spacing = ticks.length > 1 ? ticks[1]! - ticks[0]! : 1;
    const digits = Math.min(100, Math.max(0, 1 - Math.floor(Math.log10(spacing))));
    const labels = numericLabels(
      ticks.map((tick) => Number(tick.toFixed(digits))),
      axis,
    );
    if (vertical) ax.set_yticks(ticks, labels);
    else ax.set_xticks(ticks, labels);
  }
  decorate(panel.xAxis, flip, !!panel.labels);
  decorate(panel.yAxis, !flip);
}
