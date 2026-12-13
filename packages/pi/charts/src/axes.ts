import { dateValue, type Panel } from "./spec.ts";
import { dateTicks } from "./vendor/mpl/core/dates.js";
import { autoTicks } from "./vendor/mpl/core/ticker.js";
import { type Axes, DayLocator } from "./vendor/mpl/index.js";

type Axis = NonNullable<Panel["xAxis"]>;
const day = 86_400_000;

/** Formatting runs in Node, not the codemode sandbox, so agents do not need Intl. */
export function formatter(axis: Axis) {
  const options: Intl.NumberFormatOptions = { maximumSignificantDigits: 17 };
  switch (axis.format) {
    case "date":
    case "time": {
      const date = new Intl.DateTimeFormat(
        "en-US",
        axis.format === "date"
          ? { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }
          : { timeZone: "UTC", hourCycle: "h23", hour: "2-digit", minute: "2-digit" },
      );
      return (value: number) => date.format(value);
    }
    case "duration":
      return (seconds: number) => {
        const [divisor, suffix] =
          Math.abs(seconds) >= 3600
            ? [3600, "h"]
            : Math.abs(seconds) >= 60
              ? [60, "min"]
              : [1, "s"];
        return `${Number((seconds / divisor).toPrecision(4))} ${suffix}`;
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
    case "currency": {
      const money = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: axis.currency ?? "USD",
        maximumFractionDigits: 20,
      });
      return (value: number) => money.format(value);
    }
    case "percent":
      options.style = "percent";
      break;
    case "compact":
      options.notation = "compact";
      options.maximumSignificantDigits = 3;
      break;
    case "integer": {
      const integers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
      return (value: number) => integers.format(value);
    }
  }
  const numbers = new Intl.NumberFormat("en-US", options);
  return (value: number) => numbers.format(value);
}

// A compact unit is useful only while the labels still distinguish the values.
function numericLabels(values: number[], axis: Axis) {
  const labels = values.map(formatter(axis));
  if (new Set(labels).size === new Set(values).size) return labels;
  if (axis.format === "bytes") return values.map((value) => `${value} B`);
  if (axis.format === "duration") return values.map((value) => `${value} s`);
  return values.map(formatter({ format: "number" }));
}

function dateLabels(values: number[], axis: Axis) {
  const labels = values.map(formatter(axis));
  const instants = values.map((value) => new Date(value).toISOString());
  const dates = instants.map((instant) => instant.slice(0, 10));
  if (axis.format === "date" && new Set(labels).size === new Set(values).size) return labels;
  const showDate = axis.format === "date" || new Set(dates).size > 1;
  const end = values.some((value) => value % 1000)
    ? 23
    : values.some((value) => value % 60000)
      ? 19
      : 16;
  return instants.map((instant, i) => (showDate ? `${dates[i]} ` : "") + instant.slice(11, end));
}

/** Map the data domain to positions shared by all series, references and annotations. */
export function coordinates(panel: Panel) {
  const first = panel.marks.find(
    (m): m is Extract<Panel["marks"][number], { type: "line" | "area" | "bar" | "point" }> =>
      m.type === "line" || m.type === "area" || m.type === "bar" || m.type === "point",
  );
  const values = first?.x ?? panel.x;
  const dates = panel.xAxis?.format === "date" || panel.xAxis?.format === "time";
  const bars = panel.marks.some((m) => m.type === "bar");
  const categorical = bars || (!dates && typeof values?.[0] === "string");
  const categories = categorical ? (values ?? first?.y.map((_, i) => i)) : undefined;
  const dateRange = dates && !categorical ? { min: Infinity, max: -Infinity } : undefined;
  function position(value: number | string) {
    if (!categories) {
      const x = typeof value === "number" ? value : dateValue(value);
      if (!Number.isFinite(x)) throw new Error(`Unknown x coordinate: ${value}`);
      if (dateRange) {
        dateRange.min = Math.min(dateRange.min, x);
        dateRange.max = Math.max(dateRange.max, x);
      }
      return x;
    }
    const index = categories.findIndex((item) => item === value);
    if (index < 0) throw new Error(`Unknown x category: ${value}`);
    return index;
  }
  let labels = categories?.map(String);
  if (categories && panel.xAxis?.format) {
    if (dates)
      labels = dateLabels(
        categories.map((value) => dateValue(String(value))),
        panel.xAxis,
      );
    else if (panel.xAxis.format !== "integer" || !categories.every(Number.isInteger))
      labels = numericLabels(categories.map(Number), panel.xAxis);
  }
  return {
    labels,
    named: !!values && !dates && categorical,
    dateRange,
    position,
    series(x: (string | number)[] | undefined, length: number) {
      const xs = x ?? panel.x;
      if (categorical || !xs) return Array.from({ length }, (_, i) => i);
      return xs.map(position);
    },
  };
}

/** Retain named categories. Only thin ticks on an ordinal or calendar scale. */
export function categoryTicks(
  ax: Axes,
  labels: string[],
  vertical: boolean,
  width: number,
  named = true,
) {
  const longest = labels.reduce((len, text) => Math.max(len, text.length), 0);
  const rotate = !vertical && longest * labels.length * 8 > width;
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

// mpl locators work in UTC days. Keep marks, rules and text in epoch milliseconds.
function calendarTicks(ax: Axes, axis: Axis, min: number, max: number, width: number) {
  if (!Number.isFinite(min)) return;
  if (min === max) {
    const pad = axis.format === "date" ? day : day / 24;
    ax.set_xlim(min - pad, min + pad);
    ax.set_xticks([min], dateLabels([min], axis));
    return;
  }
  const span = max - min;
  // With only one finite y value, mpl autoscales a single epoch timestamp by
  // several years. Use the full requested domain, including the missing days.
  ax.set_xlim(min - span * 0.05, max + span * 0.05);
  const locator =
    axis.format === "date" && span >= day && span < 5 * day
      ? new DayLocator().spec
      : ({ kind: "auto" } as const);
  const { locs } = dateTicks(locator, [min / day, max / day]);
  const ticks = [...new Set(locs.map((value) => Math.round(value * day)))].filter(
    (value) => value >= min && value <= max,
  );
  const step = Math.max(1, Math.ceil(ticks.length / Math.max(2, Math.floor(width / 75))));
  const visible = ticks.filter((_, i) => i % step === 0);
  ax.set_xticks(visible, dateLabels(visible, axis), { rotation: 30, ha: "right" });
}

/** Apply labels and numeric formatting after mpl has established each axis's limits. */
export function decorateAxes(
  ax: Axes,
  panel: Panel,
  domain: ReturnType<typeof coordinates>,
  width: number,
) {
  const flip = !!panel.horizontal;
  const { labels, named, dateRange } = domain;
  if (labels) categoryTicks(ax, labels, flip, width, named);
  if (flip) {
    ax.invert_yaxis();
    ax.grid(false);
    ax.grid(true, { axis: "x" });
  }
  if (dateRange && panel.xAxis) calendarTicks(ax, panel.xAxis, dateRange.min, dateRange.max, width);
  const [left, right, bottom, top] = ax.axis();
  function decorate(axis: Axis | undefined, vertical: boolean, categories: boolean) {
    if (!axis) return;
    if (axis.label) {
      if (vertical) ax.set_ylabel(axis.label);
      else ax.set_xlabel(axis.label);
    }
    if (categories || !axis.format || axis.format === "date" || axis.format === "time") return;
    const [min, max] = vertical ? [bottom, top] : [left, right];
    const ticks = autoTicks(min, max, vertical ? 6 : 5).filter(
      (tick) => tick >= min && tick <= max && (axis.format !== "integer" || Number.isInteger(tick)),
    );
    if (!ticks.length) return;
    // Remove floating-point noise from regular ticks, not significant digits from observations.
    const spacing = ticks.length > 1 ? ticks[1]! - ticks[0]! : 1;
    const digits = Math.min(100, Math.max(0, 1 - Math.floor(Math.log10(spacing))));
    const values = numericLabels(
      ticks.map((tick) => Number(tick.toFixed(digits))),
      axis,
    );
    if (vertical) ax.set_yticks(ticks, values);
    else ax.set_xticks(ticks, values);
  }
  decorate(panel.xAxis, flip, !!labels);
  decorate(panel.yAxis, !flip, false);
}
