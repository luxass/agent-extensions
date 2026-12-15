import { stripVTControlCharacters } from "node:util";

import { formatter } from "./axes.ts";
import { type Axis, isSeries, type Panel } from "./spec.ts";

/** A chart label occupies one terminal line, even when supplied by a tool. */
export function plainLabel(value: string) {
  return stripVTControlCharacters(value)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim();
}

function describeNumber(axis?: Axis, exact = false) {
  // Integer and compact ticks are for the axis, not individual values (e.g. a rule at 12.5).
  const format = formatter(
    axis?.format === "integer" || axis?.format === "compact" ? {} : (axis ?? {}),
  );
  return (value: number | null) => {
    if (value === null) return "No data";
    if (exact) return String(value);
    if (axis?.format === "duration" && Math.abs(value) < 60) {
      const seconds = Number(value.toPrecision(6));
      return `${seconds} ${Math.abs(seconds) === 1 ? "second" : "seconds"}`;
    }
    if (axis?.format === "percent") return format(Number(value.toPrecision(5)));
    if (axis?.format === "currency") {
      const amount = format(Number(value.toPrecision(6)));
      if (value !== 0 && amount === format(0)) return `${value} ${axis.currency ?? "USD"}`;
      return amount;
    }
    return format(value);
  };
}

function describeCategory(axis?: Axis, exact = false) {
  const format = describeNumber(axis, exact);
  return (value: string | number) => {
    if (typeof value === "string") return plainLabel(value);
    return axis?.label ? `${plainLabel(axis.label)} ${format(value)}` : format(value);
  };
}

type SeriesValues = { y: (number | null)[] } | { start: number[]; end: number[] };

// Read from the original arrays, never from a stack baseline or a rounded tick.
function seriesRows(
  panel: Panel,
  mark: SeriesValues & { x?: number[] | string[] },
  exact: boolean,
) {
  const x = mark.x ?? panel.x;
  const category = describeCategory(panel.xAxis, exact);
  const value = describeNumber(panel.yAxis, exact);
  return {
    count: "y" in mark ? mark.y.length : mark.start.length,
    row(i: number) {
      const label = category(x?.[i] ?? i);
      if ("y" in mark) return { label, value: value(mark.y[i]!) };
      return { label, value: `${value(mark.start[i]!)} – ${value(mark.end[i]!)}` };
    },
  };
}

/** Describe only the visible rows. Histograms expose the actual samples, including duplicates. */
export function inspectMark(panel: Panel, index: number, exact = false) {
  const mark = panel.marks[index]!;
  if (isSeries(mark)) return seriesRows(panel, mark, exact);
  if (mark.type === "heatmap") {
    const width = mark.values[0]!.length;
    const value = describeNumber();
    return {
      count: mark.values.length * width,
      row(i: number) {
        const x = i % width;
        const y = Math.floor(i / width);
        return {
          label: plainLabel(`${mark.x?.[x] ?? x} · ${mark.y?.[y] ?? y}`),
          value: value(mark.values[y]![x]!),
        };
      },
    };
  }
  if (mark.type === "pie") {
    const total = mark.values.reduce((sum, n) => sum + n, 0);
    const value = describeNumber();
    const share = describeNumber({ format: "percent" });
    return {
      count: mark.values.length,
      row(i: number) {
        const n = mark.values[i]!;
        return { label: plainLabel(mark.labels[i]!), value: `${value(n)} (${share(n / total)})` };
      },
    };
  }
  const category = describeCategory(panel.xAxis, exact);
  const value = describeNumber(panel.yAxis, exact);
  if (mark.type === "histogram") {
    return {
      count: mark.x.length,
      row: (i: number) => ({ label: `Sample ${i + 1}`, value: category(mark.x[i]!) }),
    };
  }
  if (mark.type === "text") {
    return {
      count: 1,
      row: () => ({
        label: plainLabel(mark.text),
        value: `${category(mark.x)} · ${value(mark.y)}`,
      }),
    };
  }
  return {
    count: 1,
    row: () => ({
      label: plainLabel(mark.label ?? (mark.x === undefined ? "Y rule" : "X rule")),
      value: mark.x === undefined ? value(mark.y) : category(mark.x),
    }),
  };
}
