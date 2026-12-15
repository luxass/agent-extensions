import { writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  isKeyRelease,
  Key,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import type { inspectionScene } from "./inspector-frame.ts";
import { isSeries, parseChart } from "./spec.ts";
import { chartPicture } from "./viewer.ts";

type Chart = ReturnType<typeof parseChart>;

async function saveChart(ctx: ExtensionContext, chart: Chart, signal: AbortSignal) {
  const path = await ctx.ui.input("Save a new .png or .svg file", "chart.png", { signal });
  if (!path?.trim() || signal.aborted) return;
  const file = resolve(ctx.cwd, path.trim());
  const extension = extname(file).toLowerCase();
  if (extension !== ".png" && extension !== ".svg") {
    ctx.ui.notify("Use a .png or .svg filename.", "warning");
    return;
  }
  const { layoutChart } = await import("./render.ts");
  if (signal.aborted) return;
  const figure = layoutChart(chart, ctx.ui.theme);
  const bytes = extension === ".svg" ? figure.toSVG() : figure.toPNGSync({ scale: 1.5 });
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  if (!signal.aborted) ctx.ui.notify(`Saved ${JSON.stringify(file)}`);
}

async function inspect(ctx: ExtensionContext, chart: Chart, signal: AbortSignal, canSave: boolean) {
  const panels = "panels" in chart ? chart.panels : [chart];
  const images = !!getCapabilities().images;
  const { inspectMark, plainLabel } = await import("./inspector-data.ts");
  const renderer = images ? await import("./inspector-frame.ts") : undefined;
  if (signal.aborted) return;

  let panelIndex = 0;
  let markIndex = 0;
  let position = 0;
  let expanded = false;
  let table = !images;
  let series = inspectMark(panels[0]!, 0);
  const selected = () => (expanded ? panels[panelIndex]! : chart);

  let category: string | number | undefined;
  function switchSeries(nextPanel: number, nextMark: number) {
    const current = panels[panelIndex]!;
    const before = current.marks[markIndex]!;
    const next = panels[nextPanel]!;
    const after = next.marks[nextMark]!;
    series = inspectMark(next, nextMark);
    // Keep x across sparse series and intervening rules or annotations.
    if (isSeries(before)) category = (before.x ?? current.x)?.[position] ?? position;
    let nextPosition = 0;
    if (isSeries(after) && category !== undefined) {
      const values = after.x ?? next.x;
      if (values) {
        nextPosition =
          values[position] === category
            ? position
            : Math.max(
                0,
                values.findIndex((v) => v === category),
              );
      } else if (
        typeof category === "number" &&
        Number.isInteger(category) &&
        category >= 0 &&
        category < series.count
      ) {
        nextPosition = category;
      }
    }
    panelIndex = nextPanel;
    markIndex = nextMark;
    position = nextPosition;
  }

  let source: Chart | undefined;
  let frame: ReturnType<typeof inspectionScene> | undefined;
  let dirty = true;
  let data = "";
  let warning = "";
  function redraw() {
    if (!renderer || table || !dirty) return;
    dirty = false;
    try {
      if (!frame || source !== selected()) {
        source = selected();
        frame = renderer.inspectionScene(source, ctx.ui.theme);
      }
      const scene = frame(expanded ? 0 : panelIndex, markIndex, position, series.row(position));
      data = renderer.inspectionPng(scene);
      warning = "";
    } catch (error) {
      // A caller of show() supplies its own fallback if we can't open the chart.
      if (!canSave && !data) throw error;
      frame = undefined;
      warning = "Cannot draw this view. Showing data instead.";
    }
  }

  redraw();
  const save = await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
    const picture = chartPicture(theme);
    const close = () => done(false);
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
    return {
      render(width) {
        redraw();
        const panel = panels[panelIndex]!;
        const mark = panel.marks[markIndex]!;
        const name = "label" in mark && mark.label ? plainLabel(mark.label) : mark.type;
        const lines: string[] = [];
        const room = Math.max(1, tui.terminal.rows - 8);
        if (!table && !warning) lines.push(...picture.render(data, width, room));
        if (warning) lines.push(theme.fg("warning", truncateToWidth(warning, width)));
        const status = [
          panels.length > 1 &&
            `Panel ${panelIndex + 1}/${panels.length}${expanded ? " (expanded)" : ""}`,
          panel.title && plainLabel(panel.title),
          panel.marks.length > 1 ? `${name} ${markIndex + 1}/${panel.marks.length}` : name,
        ];
        lines.push(theme.fg("accent", truncateToWidth(status.filter(Boolean).join(" · "), width)));
        const visible = table || warning ? inspectMark(panel, markIndex, true) : series;
        const rows = table || warning ? Math.min(room, series.count) : 1;
        const first = Math.max(0, Math.min(position - Math.floor(rows / 2), series.count - rows));
        for (let i = first; i < first + rows; i++) {
          const { label, value } = visible.row(i);
          const line = truncateToWidth(
            `${i === position ? "›" : " "} ${i + 1}/${series.count}  ${label} · ${value}`,
            width,
          );
          lines.push(i === position ? theme.fg("accent", line) : line);
        }
        const help = [
          series.count > 1 && "←→ value",
          panel.marks.length > 1 && "↑↓ series",
          panels.length > 1 && `Tab panel · Enter ${expanded ? "back" : "expand"}`,
          images && (table ? "d chart" : "d data"),
          canSave && "s save",
          "Esc close",
        ];
        lines.push(theme.fg("dim", truncateToWidth(help.filter(Boolean).join(" · "), width)));
        return lines;
      },
      invalidate: picture.invalidate,
      dispose: () => signal.removeEventListener("abort", close),
      handleInput(data) {
        if (isKeyRelease(data) || signal.aborted) return;
        const panel = panels[panelIndex]!;
        if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return close();
        if (canSave && matchesKey(data, "s")) return done(true);
        if (
          panels.length > 1 &&
          (matchesKey(data, Key.tab) || matchesKey(data, Key.shift(Key.tab)))
        ) {
          const step = matchesKey(data, Key.tab) ? 1 : -1;
          switchSeries((panelIndex + step + panels.length) % panels.length, 0);
        } else if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
          const step = matchesKey(data, Key.up) ? -1 : 1;
          switchSeries(panelIndex, (markIndex + step + panel.marks.length) % panel.marks.length);
        } else if (matchesKey(data, Key.left)) position = Math.max(0, position - 1);
        else if (matchesKey(data, Key.right)) position = Math.min(series.count - 1, position + 1);
        else if (matchesKey(data, Key.home)) position = 0;
        else if (matchesKey(data, Key.end)) position = series.count - 1;
        else if (images && matchesKey(data, "d")) table = !table;
        else if (panels.length > 1 && keys.matches(data, "tui.select.confirm"))
          expanded = !expanded;
        else return;
        // Pi may combine several key repeats into one terminal refresh.
        dirty = true;
        tui.requestRender();
      },
    };
  });
  if (canSave && save && !signal.aborted) await saveChart(ctx, selected(), signal);
}

/**
 * Show a temporary dashboard without adding it to /chart history.
 */
export async function showChart(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  input: unknown,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (ctx.mode !== "tui" || !getCapabilities().images) return false;
  const controller = new AbortController();
  const stop = pi.on("session_shutdown", () => controller.abort());
  const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    await inspect(ctx, parseChart(structuredClone(input)), lifetime, false);
    signal?.throwIfAborted();
    return true;
  } finally {
    stop();
  }
}

/** Keep only the most recent successful interactive tool call, never another extension's data. */
export function registerChartInspector(pi: ExtensionAPI) {
  let latest: unknown;
  let branch = new AbortController();
  const reset = () => {
    latest = undefined;
    branch.abort();
    branch = new AbortController();
  };
  pi.on("session_shutdown", reset);
  pi.on("session_tree", reset);
  pi.registerCommand("chart", {
    description: "Inspect the last codemode chart or save a PNG or SVG",
    async handler(_args, ctx) {
      if (ctx.mode !== "tui") return ctx.ui.notify("/chart needs Pi's terminal interface.");
      if (!latest) return ctx.ui.notify("Run chart_render in codemode on this branch first.");
      const { signal } = branch;
      try {
        await inspect(ctx, parseChart(latest), signal, true);
      } catch (error) {
        if (!signal.aborted)
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });
  return {
    capture(input: unknown) {
      const current = branch;
      return () => {
        if (!current.signal.aborted) latest = structuredClone(input);
      };
    },
  };
}
