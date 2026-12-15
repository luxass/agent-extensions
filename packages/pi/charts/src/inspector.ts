import { writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  isKeyRelease,
  Key,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import { isSeries, type Panel, parseChart } from "./spec.ts";
import { chartPicture } from "./viewer.ts";

type Chart = ReturnType<typeof parseChart>;

// Read only the visible rows. Use the original input, not stacked positions or rounded ticks.
function observations(panel: Panel, index: number) {
  const mark = panel.marks[index]!;
  if (mark.type === "heatmap") {
    const width = mark.values[0]!.length;
    return {
      count: mark.values.length * width,
      row(i: number) {
        const x = i % width;
        const y = Math.floor(i / width);
        return { x: mark.x?.[x] ?? x, y: mark.y?.[y] ?? y, value: mark.values[y]![x] };
      },
    };
  }
  if (mark.type === "pie") {
    return {
      count: mark.values.length,
      row: (i: number) => ({ label: mark.labels[i], value: mark.values[i] }),
    };
  }
  if (mark.type === "histogram") {
    return { count: mark.x.length, row: (i: number) => ({ sample: mark.x[i] }) };
  }
  if (isSeries(mark)) {
    const columns = Object.entries(mark).filter(
      (entry): entry is [string, (number | null)[]] => entry[0] !== "x" && Array.isArray(entry[1]),
    );
    return {
      count: columns[0]![1].length,
      row(i: number) {
        const x = mark.x?.[i] ?? panel.x?.[i] ?? i;
        return { x, ...Object.fromEntries(columns.map(([key, values]) => [key, values[i]])) };
      },
    };
  }
  return { count: 1, row: () => mark };
}

async function saveChart(ctx: ExtensionCommandContext, chart: Chart, signal: AbortSignal) {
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

async function inspect(ctx: ExtensionCommandContext, chart: Chart, signal: AbortSignal) {
  const panels = "panels" in chart ? chart.panels : [chart];
  let panelIndex = 0;
  let markIndex = 0;
  let position = 0;
  let expanded = false;
  const images = !!getCapabilities().images;
  let table = !images;
  const renderer = images ? await import("./render.ts") : undefined;
  if (signal.aborted) return;

  const selected = () => (expanded ? panels[panelIndex]! : chart);
  const save = await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
    const picture = chartPicture(theme);
    let source: Chart | undefined;
    let data = "";
    let warning = "";
    const close = () => done(false);
    signal.addEventListener("abort", close, { once: true });
    return {
      render(width) {
        const panel = panels[panelIndex]!;
        const mark = panel.marks[markIndex]!;
        const series = observations(panel, markIndex);
        const label = "label" in mark && mark.label ? mark.label : mark.type;
        const lines: string[] = [];
        const room = Math.max(1, tui.terminal.rows - 8);
        if (!table && renderer) {
          if (source !== selected()) {
            source = selected();
            try {
              data = Buffer.from(renderer.renderChart(source, theme)).toString("base64");
              warning = "";
            } catch {
              warning = "Cannot draw this view. Showing data instead.";
            }
          }
          if (warning) lines.push(theme.fg("warning", truncateToWidth(warning, width)));
          else lines.push(...picture.render(data, width, room));
        }
        const title = panel.title ? ` · ${JSON.stringify(panel.title)}` : "";
        const status = `Panel ${panelIndex + 1}/${panels.length}${expanded ? " (expanded)" : ""} · Mark ${markIndex + 1}/${panel.marks.length} ${JSON.stringify(label)}${title}`;
        lines.push(theme.fg("accent", truncateToWidth(status, width)));
        const rows = table || warning ? Math.min(room, series.count) : 1;
        const first = Math.max(0, Math.min(position - Math.floor(rows / 2), series.count - rows));
        for (let i = first; i < first + rows; i++) {
          const line = truncateToWidth(
            `${i + 1}/${series.count}  ${JSON.stringify(series.row(i))}`,
            width,
          );
          lines.push(i === position ? theme.fg("accent", line) : line);
        }
        const help = [
          "←→ value",
          "↑↓ mark",
          panels.length > 1 && "Tab panel · Enter expand",
          images && "d data",
          "s save",
          "Esc close",
        ];
        lines.push(theme.fg("dim", truncateToWidth(help.filter(Boolean).join(" · "), width)));
        return lines;
      },
      invalidate: picture.invalidate,
      dispose: () => signal.removeEventListener("abort", close),
      handleInput(data) {
        if (isKeyRelease(data)) return;
        const panel = panels[panelIndex]!;
        const count = observations(panel, markIndex).count;
        if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return close();
        if (matchesKey(data, "s")) return done(true);
        if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift(Key.tab))) {
          const step = matchesKey(data, Key.tab) ? 1 : -1;
          panelIndex = (panelIndex + step + panels.length) % panels.length;
          markIndex = position = 0;
        } else if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
          const step = matchesKey(data, Key.up) ? -1 : 1;
          markIndex = (markIndex + step + panel.marks.length) % panel.marks.length;
          position = 0;
        } else if (matchesKey(data, Key.left)) position = Math.max(0, position - 1);
        else if (matchesKey(data, Key.right)) position = Math.min(count - 1, position + 1);
        else if (matchesKey(data, Key.home)) position = 0;
        else if (matchesKey(data, Key.end)) position = count - 1;
        else if (images && matchesKey(data, "d")) table = !table;
        else if (panels.length > 1 && keys.matches(data, "tui.select.confirm"))
          expanded = !expanded;
        else return;
        tui.requestRender();
      },
    };
  });
  if (save && !signal.aborted) await saveChart(ctx, selected(), signal);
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
        await inspect(ctx, parseChart(latest), signal);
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
