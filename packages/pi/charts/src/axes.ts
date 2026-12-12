import { dateValue, type Panel } from "./spec.ts";
import { autoTicks } from "./vendor/mpl/core/ticker.js";
import type { Axes } from "./vendor/mpl/index.js";

type Axis = NonNullable<Panel["xAxis"]>;

/** Formatting runs in Node, not the codemode sandbox, so agents do not need Intl. */
export function formatter(axis: Axis) {
  const options: Intl.NumberFormatOptions = { maximumSignificantDigits: 5 };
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
      return (value: number) => `${Number(value.toPrecision(5))} ms`;
    case "currency": {
      const currency = axis.currency ?? "USD";
      const money = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        maximumFractionDigits: 6,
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

function numeric(value: string | number) {
  return typeof value === "number" ? value : dateValue(value);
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
  function position(value: number | string) {
    if (!categories) {
      if (!Number.isFinite(numeric(value))) throw new Error(`Unknown x coordinate: ${value}`);
      return numeric(value);
    }
    const index = categories.findIndex((item) => item === value);
    if (index < 0) throw new Error(`Unknown x category: ${value}`);
    return index;
  }
  const formatX = formatter(panel.xAxis ?? {});
  return {
    labels: categories?.map((value) =>
      dates || typeof value === "number" ? formatX(numeric(value)) : value,
    ),
    position,
    series(x: (string | number)[] | undefined, length: number) {
      const xs = x ?? panel.x;
      if (categorical || !xs) return Array.from({ length }, (_, i) => i);
      return xs.map(numeric);
    },
  };
}

/** Thin crowded tick labels without dropping any observations. */
export function categoryTicks(ax: Axes, labels: string[], vertical: boolean, width: number) {
  const longest = labels.reduce((len, text) => Math.max(len, text.length), 0);
  const rotate = !vertical && longest * labels.length * 8 > width;
  const count = vertical ? 15 : Math.max(2, Math.floor(width / (rotate ? 52 : 35)));
  const step = Math.ceil(labels.length / count);
  const ticks = labels.map((_, i) => i).filter((i) => i % step === 0);
  const visible = ticks.map((index) => labels[index]!);
  if (vertical) ax.set_yticks(ticks, visible);
  else ax.set_xticks(ticks, visible, rotate ? { rotation: 35, ha: "right" } : {});
}

/** Apply labels and numeric formatting after mpl has established each axis's limits. */
export function decorateAxes(ax: Axes, panel: Panel, labels: string[] | undefined, width: number) {
  const flip = !!panel.horizontal;
  if (labels) categoryTicks(ax, labels, flip, width);
  if (flip) {
    ax.invert_yaxis();
    ax.grid(false);
    ax.grid(true, { axis: "x" });
  }
  const [left, right, bottom, top] = ax.axis();
  function decorate(axis: Axis | undefined, vertical: boolean, categories: boolean) {
    if (!axis) return;
    if (axis.label) {
      if (vertical) ax.set_ylabel(axis.label);
      else ax.set_xlabel(axis.label);
    }
    if (categories || !axis.format) return;
    const [min, max] = vertical ? [bottom, top] : [left, right];
    const format = formatter(axis);
    const ticks: number[] = [];
    const values: string[] = [];
    for (const tick of autoTicks(min, max, vertical ? 6 : 5)) {
      if (tick < min || tick > max || (axis.format === "integer" && !Number.isInteger(tick)))
        continue;
      const label = format(tick);
      if (values.at(-1) !== label) {
        ticks.push(tick);
        values.push(label);
      }
    }
    if (vertical) ax.set_yticks(ticks, values);
    else ax.set_xticks(ticks, values, axis.format === "date" ? { rotation: 30, ha: "right" } : {});
  }
  decorate(panel.xAxis, flip, !!labels);
  decorate(panel.yAxis, !flip, false);
}
