import { Type } from "typebox";

// Keep nested values intact until validation. Pi can otherwise coerce numeric strings,
// remove nulls or reject the first invalid mark before we can report the rest.
const optional = Type.Optional(Type.Unknown());
/** The two mutually exclusive roots share one tool. See parseChart for the nested grammar. */
export const chartParameters = Type.Object({
  title: optional,
  subtitle: optional,
  x: optional,
  marks: optional,
  xAxis: optional,
  yAxis: optional,
  horizontal: optional,
  barMode: optional,
  panels: optional,
  columns: optional,
  metrics: optional,
});

const numericFormats = [
  "number",
  "integer",
  "compact",
  "percent",
  "currency",
  "bytes",
  "milliseconds",
  "duration",
] as const;
const formats = [...numericFormats, "date", "time"] as const;
const colorNames = ["blue", "purple", "green", "orange", "red", "teal", "yellow", "pink"] as const;
const series = ["line", "area", "point", "bar", "interval"] as const;
const markTypes = [...series, "rule", "text", "histogram", "pie", "heatmap"] as const;
/** Date and time formats are only valid on the logical x axis. */
export type Axis = { label?: string; format?: (typeof formats)[number]; currency?: string };
type X = number[] | string[];
type Style = { color?: string; label?: string; opacity?: number };
/** Series share x coordinates. Intervals use two endpoints instead of a single y value. */
export type Series = Style & { x?: X } & (
    | { type: "line" | "area" | "point"; y: (number | null)[] }
    | { type: "bar"; y: number[] }
    | { type: "interval"; start: number[]; end: number[] }
  );
type Rule = Style & { type: "rule"; style?: "solid" | "dashed" | "dotted" } & (
    | { x: number | string; y?: never }
    | { y: number; x?: never }
  );
type Mark =
  | Series
  | Rule
  | { type: "text"; x: number | string; y: number; text: string; color?: string }
  | (Style & { type: "histogram"; x: number[]; bins?: number })
  | { type: "pie"; values: number[]; labels: string[]; innerRadius?: number; format?: "percent" }
  | { type: "heatmap"; values: number[][]; x?: string[]; y?: string[] };

/** Only series can inherit a panel's shared x coordinates. */
export function isSeries(mark: Mark): mark is Series {
  return series.some((type) => type === mark.type);
}

/** Coordinates are logical: x remains the category axis when bars are horizontal. */
export interface Panel {
  title?: string;
  subtitle?: string;
  marks: Mark[];
  x?: X;
  xAxis?: Axis;
  yAxis?: Axis;
  barMode?: "group" | "stack";
  horizontal?: boolean;
}
interface Dashboard {
  title?: string;
  subtitle?: string;
  columns?: number;
  metrics?: (Axis & { label: string; value: number; color?: string })[];
  panels: Panel[];
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isLabel = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Parse ISO dates in UTC when the input has no time zone. */
export function dateValue(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(value))
    return NaN;
  const day = value.slice(0, 10);
  const midnight = new Date(day);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return NaN;
  return Date.parse(
    value.includes("T") && !/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? `${value}Z` : value,
  );
}

/** Validate every panel before loading the renderer. Report all problems in one tool rejection. */
export function parseChart(input: unknown): Panel | Dashboard {
  const errors: string[] = [];
  const problem = (path: string, message: string) => {
    if (errors.length < 24) errors.push(`${path}: ${message}`);
  };
  function fields(obj: Record<string, unknown>, path: string, keys: string[]) {
    for (const key of Object.keys(obj)) {
      if (!keys.includes(key)) problem(`${path}.${key}`, `unknown option. Use ${keys.join(", ")}.`);
    }
  }
  function checkText(obj: Record<string, unknown>, path: string, keys: string[]) {
    for (const key of keys) {
      if (key in obj && (!isLabel(obj[key]) || obj[key].length > 200))
        problem(`${path}.${key}`, "expected 1–200 characters.");
    }
  }
  function choice(value: unknown, path: string, accepted: readonly string[]) {
    if (value !== undefined && (typeof value !== "string" || !accepted.includes(value)))
      problem(path, `use ${accepted.join(", ")}.`);
  }
  function color(value: unknown, path: string) {
    if (value !== undefined && !(typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)))
      choice(value, path, colorNames);
  }
  function integer(value: unknown, path: string, max: number) {
    if (
      value !== undefined &&
      (!isNumber(value) || !Number.isInteger(value) || value < 1 || value > max)
    )
      problem(path, `expected an integer from 1 to ${max}.`);
  }
  function list(value: unknown, path: string, max: number, length?: number): unknown[] {
    if (!Array.isArray(value) || !value.length || value.length > max) {
      problem(path, `expected an array with 1–${max} entries.`);
      return [];
    }
    if (length !== undefined && value.length !== length)
      problem(path, `${value.length} entries, expected ${length}.`);
    return value;
  }
  function numbers(value: unknown, path: string, length?: number, gaps = false, max = 100_000) {
    const data = list(value, path, max, length);
    let valid = 0;
    for (const [i, n] of data.entries()) {
      if (isNumber(n)) valid++;
      else if (!gaps || n !== null)
        problem(
          `${path}[${i}]`,
          "expected a finite number. Convert numeric strings with Number().",
        );
    }
    if (gaps && data.length && !valid) problem(path, "provide at least one observation.");
    return data;
  }
  function format(obj: Record<string, unknown>, path: string, allowDates: boolean) {
    choice(obj.format, `${path}.format`, allowDates ? formats : numericFormats);
    if (
      obj.currency !== undefined &&
      (obj.format !== "currency" ||
        typeof obj.currency !== "string" ||
        !/^[A-Z]{3}$/.test(obj.currency))
    ) {
      problem(`${path}.currency`, 'use a three-letter currency code with format: "currency".');
    }
  }
  function panel(obj: unknown, path: string) {
    if (!isRecord(obj)) return problem(path, "expected a chart object.");
    fields(obj, path, [
      "title",
      "subtitle",
      "marks",
      "x",
      "xAxis",
      "yAxis",
      "barMode",
      "horizontal",
    ]);
    checkText(obj, path, ["title", "subtitle"]);
    choice(obj.barMode, `${path}.barMode`, ["stack", "group"]);
    if (obj.horizontal !== undefined && typeof obj.horizontal !== "boolean")
      problem(`${path}.horizontal`, "expected true or false.");
    for (const key of ["xAxis", "yAxis"]) {
      const axis = obj[key];
      if (axis === undefined) continue;
      if (!isRecord(axis)) {
        problem(`${path}.${key}`, "expected an axis object.");
        continue;
      }
      fields(axis, `${path}.${key}`, ["label", "format", "currency"]);
      checkText(axis, `${path}.${key}`, ["label"]);
      format(axis, `${path}.${key}`, key === "xAxis");
    }
    const xFormat = isRecord(obj.xAxis) ? obj.xAxis.format : undefined;
    const dates = xFormat === "date" || xFormat === "time";
    const marks = list(obj.marks, `${path}.marks`, 32);
    const bars = marks.some((m) => isRecord(m) && m.type === "bar");
    const intervals = marks.some((m) => isRecord(m) && m.type === "interval");
    const histograms = marks.some((m) => isRecord(m) && m.type === "histogram");
    const maxPoints = bars || intervals ? 500 : 100_000;
    if (!bars && obj.barMode !== undefined) problem(`${path}.barMode`, "use only with bar marks.");
    if (!bars && !intervals && obj.horizontal !== undefined)
      problem(`${path}.horizontal`, "use only with bar or interval marks.");
    let domain: unknown[] | undefined;
    const references: { path: string; value: unknown }[] = [];
    function coords(value: unknown, location: string) {
      const data = list(value, location, maxPoints);
      if (!data.length) return data;
      // Unlike every() and some(), findIndex() visits empty slots in a sparse array.
      const missing = intervals ? data.findIndex((v) => v === undefined) : -1;
      if (missing !== -1)
        problem(`${location}[${missing}]`, "provide a category for each interval.");
      else if (dates && data.some((v) => !isLabel(v) || !Number.isFinite(dateValue(v))))
        problem(location, "expected ISO date strings for date or time ticks.");
      else if (!data.every(isNumber) && !data.every(isLabel))
        problem(location, "use all numbers or all labels.");
      else if (histograms && typeof data[0] === "string")
        problem(location, "histograms require numeric x coordinates on every overlaid series.");
      else if (typeof data[0] === "string" && xFormat && !dates)
        problem(location, "numeric formatting requires numeric x values.");
      if (
        domain &&
        (bars ||
          intervals ||
          (!dates && (typeof domain[0] === "string" || typeof data[0] === "string"))) &&
        (domain.length !== data.length || domain.some((v, i) => v !== data[i]))
      )
        problem(location, "categories must match across marks.");
      domain ??= data;
      return data;
    }
    const shared = obj.x === undefined ? undefined : coords(obj.x, `${path}.x`);
    for (const [index, mark] of marks.entries()) {
      const at = `${path}.marks[${index}]`;
      if (!isRecord(mark)) {
        problem(at, "expected a mark object.");
        continue;
      }
      const { type, x, y } = mark;
      if (type === undefined) problem(`${at}.type`, "missing mark type.");
      choice(type, `${at}.type`, markTypes);
      color(mark.color, `${at}.color`);
      checkText(mark, at, ["label"]);
      if (
        mark.opacity !== undefined &&
        (!isNumber(mark.opacity) || mark.opacity < 0 || mark.opacity > 1)
      )
        problem(`${at}.opacity`, "expected a number from 0 to 1.");
      const style = ["type", "color", "label", "opacity"];
      if (type === "pie" || type === "heatmap") {
        if (marks.length !== 1 || shared || obj.xAxis || obj.yAxis)
          problem(at, `use ${type} alone with labels on the mark, not panel axes.`);
      }
      switch (type) {
        case "line":
        case "area":
        case "point":
        case "bar": {
          fields(mark, at, [...style, "x", "y"]);
          const xs = x === undefined ? shared : coords(x, `${at}.x`);
          const ys = numbers(y, `${at}.y`, xs?.length, type !== "bar", maxPoints);
          if (!xs) {
            if (dates) problem(`${at}.x`, "provide ISO dates.");
            else if (ys.length)
              coords(
                ys.map((_, i) => i),
                `${at}.x`,
              );
          }
          if (obj.horizontal && type !== "bar")
            problem(at, "horizontal bars support only bars and rules.");
          break;
        }
        case "interval": {
          fields(mark, at, [...style, "x", "start", "end"]);
          if (marks.length !== 1) problem(at, "use one interval mark alone in its panel.");
          const xs = x === undefined ? shared : coords(x, `${at}.x`);
          if (!xs && dates) problem(`${at}.x`, "provide ISO dates.");
          const count = xs?.length || undefined;
          const starts = numbers(mark.start, `${at}.start`, count, false, maxPoints);
          const ends = numbers(
            mark.end,
            `${at}.end`,
            count || starts.length || undefined,
            false,
            maxPoints,
          );
          for (const [i, end] of ends.entries()) {
            const start = starts[i];
            if (!isNumber(start) || !isNumber(end)) continue;
            if (end < start)
              problem(`${at}.end[${i}]`, `must be greater than or equal to start[${i}].`);
            else if (!Number.isFinite(end - start))
              problem(`${at}.end[${i}]`, `the difference from start[${i}] must be finite.`);
          }
          break;
        }
        case "rule":
        case "text": {
          fields(
            mark,
            at,
            type === "rule" ? [...style, "x", "y", "style"] : ["type", "color", "text", "x", "y"],
          );
          if (type === "rule") {
            if ((x === undefined) === (y === undefined))
              problem(at, "a rule needs exactly one of x or y.");
            choice(mark.style, `${at}.style`, ["solid", "dashed", "dotted"]);
          } else if (x === undefined || y === undefined || !isLabel(mark.text))
            problem(at, "text requires x, y and a string in text.");
          if (y !== undefined && !isNumber(y)) problem(`${at}.y`, "expected a number.");
          if (x !== undefined) references.push({ path: `${at}.x`, value: x });
          if (type === "text" && obj.horizontal)
            problem(at, "horizontal bars support only bars and rules.");
          if (x !== undefined && dates && (!isLabel(x) || !Number.isFinite(dateValue(x))))
            problem(`${at}.x`, "expected an ISO date.");
          break;
        }
        case "histogram":
          fields(mark, at, [...style, "x", "bins"]);
          numbers(x, `${at}.x`);
          integer(mark.bins, `${at}.bins`, 500);
          if (shared || dates || bars)
            problem(
              at,
              "histograms take numeric samples on the mark, without shared x, dates or bars.",
            );
          break;
        case "pie": {
          fields(mark, at, ["type", "labels", "values", "innerRadius", "format"]);
          const values = numbers(mark.values, `${at}.values`, undefined, false, 32);
          if (values.some((v) => isNumber(v) && v < 0) || !values.some((v) => isNumber(v) && v > 0))
            problem(`${at}.values`, "expected non-negative slices with a positive sum.");
          if (!list(mark.labels, `${at}.labels`, 32, values.length).every(isLabel))
            problem(`${at}.labels`, "expected labels.");
          if (
            mark.innerRadius !== undefined &&
            (!isNumber(mark.innerRadius) || mark.innerRadius < 0 || mark.innerRadius >= 1)
          )
            problem(`${at}.innerRadius`, "expected 0 to less than 1.");
          choice(mark.format, `${at}.format`, ["percent"]);
          break;
        }
        case "heatmap": {
          fields(mark, at, ["type", "values", "x", "y"]);
          const rows = list(mark.values, `${at}.values`, 256);
          const width = Array.isArray(rows[0]) ? rows[0].length : 0;
          rows.forEach((row, i) => numbers(row, `${at}.values[${i}]`, width, false, 256));
          if (x !== undefined && !list(x, `${at}.x`, 256, width).every(isLabel))
            problem(`${at}.x`, "expected column labels.");
          if (y !== undefined && !list(y, `${at}.y`, 256, rows.length).every(isLabel))
            problem(`${at}.y`, "expected row labels.");
          break;
        }
      }
    }
    for (const reference of references) {
      if (domain && (bars || (!dates && typeof domain[0] === "string"))) {
        if (!domain.includes(reference.value)) problem(reference.path, "use a category from x.");
      } else if (!dates && !isNumber(reference.value))
        problem(reference.path, "expected a numeric x coordinate.");
    }
  }

  if (isRecord(input) && "panels" in input) {
    fields(input, "chart", ["title", "subtitle", "metrics", "columns", "panels"]);
    checkText(input, "chart", ["title", "subtitle"]);
    integer(input.columns, "columns", 3);
    if (input.metrics !== undefined) {
      list(input.metrics, "metrics", 6).forEach((metric, i) => {
        const path = `metrics[${i}]`;
        if (!isRecord(metric)) return problem(path, "expected a metric object.");
        fields(metric, path, ["label", "value", "color", "format", "currency"]);
        if (!isLabel(metric.label) || !isNumber(metric.value))
          problem(path, "provide a label and a numeric value.");
        format(metric, path, false);
        color(metric.color, `${path}.color`);
      });
    }
    list(input.panels, "panels", 9).forEach((item, index) => panel(item, `panels[${index}]`));
  } else panel(input, "chart");
  if (errors.length) throw new Error(`chart_render: fix these options:\n${errors.join("\n")}`);
  return input as Panel | Dashboard;
}

/** Resolve a palette name or explicit hex value without exposing renderer-specific color syntax. */
export function markColor(name: string | undefined, cycle: readonly string[], index: number) {
  if (name?.startsWith("#")) return name;
  const slot = name ? colorNames.findIndex((color) => name === color) : index % cycle.length;
  return cycle[slot]!;
}
