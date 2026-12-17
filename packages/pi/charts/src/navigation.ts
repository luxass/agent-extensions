import { Key, matchesKey } from "@earendil-works/pi-tui";

import { formatter } from "./axes.ts";
import { chartTerminalLabel } from "./labels.ts";
import { type Axis, isSeries, type Panel, type parseChart } from "./spec.ts";

// Tick labels can be abbreviated or rounded to integers. Read the actual observation instead.
function describe(value: string | number | null, axis: Axis = {}) {
  if (value === null) return "No data";
  if (typeof value === "string") return value;
  if (axis.format === "integer" || axis.format === "compact") return String(value);
  if (axis.format === "duration" && Math.abs(value) < 60) {
    const seconds = Number(value.toPrecision(6));
    return `${seconds} ${Math.abs(seconds) === 1 ? "second" : "seconds"}`;
  }
  const format = formatter(axis);
  if (axis.format === "percent") return format(Number(value.toPrecision(5)));
  if (axis.format === "currency") {
    const rounded = format(Number(value.toPrecision(6)));
    if (value !== 0 && rounded === format(0)) return `${value} ${axis.currency ?? "USD"}`;
    return rounded;
  }
  return format(value);
}

function seriesValues(
  mark: { y: (number | null)[] } | { start: number[]; end: number[] },
  axis?: Axis,
) {
  if ("y" in mark)
    return { count: mark.y.length, value: (i: number) => describe(mark.y[i]!, axis) };
  return {
    count: mark.start.length,
    value: (i: number) => `${describe(mark.start[i]!, axis)} – ${describe(mark.end[i]!, axis)}`,
  };
}

function observations(panel: Panel, index: number) {
  const mark = panel.marks[index]!;
  const x = (n: string | number) => describe(n, panel.xAxis);
  const y = (n: number) => describe(n, panel.yAxis);
  if (isSeries(mark)) {
    const series = seriesValues(mark, panel.yAxis);
    const xs = mark.x ?? panel.x;
    return { count: series.count, row: (i: number) => `${x(xs?.[i] ?? i)} · ${series.value(i)}` };
  }
  if (mark.type === "heatmap") {
    const width = mark.values[0]!.length;
    return {
      count: mark.values.length * width,
      row(i: number) {
        const col = i % width;
        const row = Math.floor(i / width);
        return `${mark.x?.[col] ?? col} · ${mark.y?.[row] ?? row} · ${mark.values[row]![col]}`;
      },
    };
  }
  if (mark.type === "pie")
    return {
      count: mark.values.length,
      row: (i: number) => `${mark.labels[i]} · ${mark.values[i]}`,
    };
  if (mark.type === "histogram")
    return { count: mark.x.length, row: (i: number) => `Sample ${i + 1} · ${x(mark.x[i]!)}` };
  if (mark.type === "text")
    return { count: 1, row: () => `${mark.text} · ${x(mark.x)} · ${y(mark.y)}` };
  return { count: 1, row: () => (mark.x === undefined ? `Y · ${y(mark.y)}` : `X · ${x(mark.x)}`) };
}

/**
 * Inspect source observations rather than the renderer's coordinates or tick labels.
 */
export function chartNavigation(chart: ReturnType<typeof parseChart>) {
  const panels = "panels" in chart ? chart.panels : [chart];
  let panelIndex = 0;
  let markIndex = 0;
  let position = 0;
  let category: string | number | undefined;
  let series = observations(panels[0]!, 0);

  function switchSeries(nextPanel: number, nextMark: number) {
    const before = panels[panelIndex]!;
    const current = before.marks[markIndex]!;
    if (isSeries(current)) category = (current.x ?? before.x)?.[position] ?? position;
    panelIndex = nextPanel;
    markIndex = nextMark;
    const panel = panels[panelIndex]!;
    const mark = panel.marks[markIndex]!;
    series = observations(panel, markIndex);
    // Keep the same x across sparse series, even with a rule or annotation in between.
    if (!isSeries(mark) || category === undefined) {
      position = 0;
      return;
    }
    const xs = mark.x ?? panel.x;
    if (xs) {
      if (xs[position] !== category)
        position = Math.max(
          0,
          xs.findIndex((v) => v === category),
        );
    } else {
      position =
        typeof category === "number" &&
        Number.isInteger(category) &&
        category >= 0 &&
        category < series.count
          ? category
          : 0;
    }
  }

  return {
    get selected() {
      return [panelIndex, markIndex, position] as const;
    },
    move(key: string) {
      const marks = panels[panelIndex]!.marks;
      if (matchesKey(key, Key.left)) position = Math.max(0, position - 1);
      else if (matchesKey(key, Key.right)) position = Math.min(series.count - 1, position + 1);
      else if (matchesKey(key, Key.home)) position = 0;
      else if (matchesKey(key, Key.end)) position = series.count - 1;
      else if (matchesKey(key, Key.up) || matchesKey(key, Key.down)) {
        const step = matchesKey(key, Key.up) ? -1 : 1;
        switchSeries(panelIndex, (markIndex + step + marks.length) % marks.length);
      } else if (
        panels.length > 1 &&
        (matchesKey(key, Key.tab) || matchesKey(key, Key.shift(Key.tab)))
      ) {
        const step = matchesKey(key, Key.tab) ? 1 : -1;
        switchSeries((panelIndex + step + panels.length) % panels.length, 0);
      } else return false;
      return true;
    },
    footer() {
      const panel = panels[panelIndex]!;
      const mark = panel.marks[markIndex]!;
      const name = "label" in mark && mark.label ? mark.label : mark.type;
      const status = [
        panels.length > 1 && `Panel ${panelIndex + 1}/${panels.length}`,
        panel.title,
        panel.marks.length > 1 ? `${name} ${markIndex + 1}/${panel.marks.length}` : name,
      ];
      const help = [
        series.count > 1 && "←→ value",
        panel.marks.length > 1 && "↑↓ series",
        panels.length > 1 && "Tab panel",
      ];
      return {
        status: chartTerminalLabel(status.filter(Boolean).join(" · ")),
        value: chartTerminalLabel(`${position + 1}/${series.count}  ${series.row(position)}`),
        help: help.filter(Boolean).join(" · "),
      };
    },
  };
}
