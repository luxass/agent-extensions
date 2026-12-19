import { writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { deserialize } from "node:v8";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
  Key,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import { parseChart } from "./spec.ts";

type ChartSettings = ReturnType<ExtensionAPI["getSettings"]> & {
  charts?: { inspection?: unknown };
};

async function loadChartInspection({ charts }: ChartSettings) {
  if (charts?.inspection === "values") return (await import("./navigation.ts")).chartNavigation;
  if (charts?.inspection === "highlight") return (await import("./highlight.ts")).inspectChart;
  return undefined;
}

async function saveChart(
  ctx: ExtensionContext,
  chart: ReturnType<typeof parseChart>,
  signal: AbortSignal,
) {
  const name = await ctx.ui.input("Save a new .png or .svg file", "chart.png", { signal });
  if (!name?.trim() || signal.aborted) return;
  const file = resolve(ctx.cwd, name.trim());
  const extension = extname(file).toLowerCase();
  if (extension !== ".png" && extension !== ".svg") {
    ctx.ui.notify("Use a .png or .svg filename.", "warning");
    return;
  }
  const { layoutChart, renderChart } = await import("./render.ts");
  if (signal.aborted) return;
  const bytes =
    extension === ".svg"
      ? layoutChart(chart, ctx.ui.theme).toSVG()
      : renderChart(chart, ctx.ui.theme);
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  if (!signal.aborted) ctx.ui.notify(`Saved ${JSON.stringify(file)}`);
}

/** Return false only when the caller should provide an alternative to terminal images. */
export async function showChart(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  source: { input: unknown } | { history: readonly Buffer[]; index: number },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (ctx.mode !== "tui" || !getCapabilities().images) return false;

  const shutdown = new AbortController();
  const stop = pi.on("session_shutdown", () => shutdown.abort());
  const lifetime = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
  try {
    const charts =
      "history" in source ? source : { chart: structuredClone(parseChart(source.input)) };
    const count = "history" in charts ? charts.history.length : 0;
    const [{ renderChart }, inspect] = await Promise.all([
      import("./render.ts"),
      loadChartInspection(pi.getSettings?.() ?? {}),
    ]);
    lifetime.throwIfAborted();
    function open(index: number) {
      const chart =
        "chart" in charts ? charts.chart : parseChart(deserialize(charts.history[index]!));
      const png = Buffer.from(renderChart(chart, ctx.ui.theme)).toString("base64");
      return { index, chart, png };
    }
    let current = open("index" in charts ? charts.index : 0);

    // Use the editor slot. Overlay compositing can split a terminal image sequence.
    const save = await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
      const close = () => done(false);
      lifetime.addEventListener("abort", close, { once: true });
      let inspection: ReturnType<NonNullable<typeof inspect>> | undefined;
      let picture: Image | undefined;
      let height = 0;
      let displayed: string | undefined;
      return {
        render(width) {
          const rows = Math.max(1, tui.terminal.rows - (inspection ? 8 : 6));
          const png = inspection && "png" in inspection ? inspection.png : current.png;
          if (!picture || height !== rows || displayed !== png) {
            height = rows;
            displayed = png;
            picture = new Image(
              png,
              "image/png",
              { fallbackColor: (text) => theme.fg("muted", text) },
              { maxWidthCells: 136, maxHeightCells: rows, imageId: picture?.getImageId() },
            );
          }
          const position = count > 1 && `Chart ${current.index + 1}/${count}`;
          const saveHint = count > 0 && "s save";
          const dim = (...parts: (string | false)[]) =>
            theme.fg("dim", truncateToWidth(parts.filter(Boolean).join(" · "), width));
          if (inspection) {
            const { status, value, help } = inspection.footer();
            return [
              ...picture.render(width),
              dim(position, status),
              theme.fg("accent", truncateToWidth(value, width)),
              dim("Esc back", help, saveHint, "q close"),
            ];
          }
          return [
            ...picture.render(width),
            dim(
              position,
              count > 1 && "← older · → newer",
              inspect !== undefined && "Enter inspect",
              saveHint,
              position && inspect ? "Esc/q" : "Esc or q to close",
            ),
          ];
        },
        invalidate: () => picture?.invalidate(),
        handleInput(data) {
          if (isKeyRelease(data) || lifetime.aborted) return;
          if (matchesKey(data, "q")) return close();
          if (count > 0 && matchesKey(data, "s")) return done(true);
          if (keys.matches(data, "tui.select.cancel")) {
            if (!inspection) return close();
            inspection = undefined;
          } else if (inspection) {
            if (!inspection.move(data)) return;
          } else if (inspect && keys.matches(data, "tui.select.confirm")) {
            inspection = inspect(current.chart, ctx.ui.theme);
          } else if (count > 1 && (matchesKey(data, Key.left) || matchesKey(data, Key.right))) {
            const next = current.index + (matchesKey(data, Key.left) ? 1 : -1);
            if (next < 0 || next >= count) return;
            try {
              current = open(next);
            } catch {
              return ctx.ui.notify(
                `Cannot display chart ${next + 1}. Keeping the current chart.`,
                "warning",
              );
            }
          } else return;
          tui.requestRender();
        },
        dispose: () => lifetime.removeEventListener("abort", close),
      };
    });
    if (count > 0 && save && !lifetime.aborted) await saveChart(ctx, current.chart, lifetime);
    signal?.throwIfAborted();
    return true;
  } catch (error) {
    // A caller must not open a fallback in the next session.
    if (shutdown.signal.aborted) return true;
    throw error;
  } finally {
    stop();
  }
}
