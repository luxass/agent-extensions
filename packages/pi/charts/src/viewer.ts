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
    const { renderChart } = await import("./render.ts");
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
      let picture: Image | undefined;
      let height = 0;
      let displayed: string | undefined;
      return {
        render(width) {
          const rows = Math.max(1, tui.terminal.rows - 6);
          if (!picture || height !== rows || displayed !== current.png) {
            height = rows;
            displayed = current.png;
            picture = new Image(
              current.png,
              "image/png",
              { fallbackColor: (text) => theme.fg("muted", text) },
              { maxWidthCells: 136, maxHeightCells: rows, imageId: picture?.getImageId() },
            );
          }
          const hints = [
            count > 1 && `Chart ${current.index + 1}/${count}`,
            count > 1 && "← older · → newer",
            count > 0 && "s save",
            "Esc or q to close",
          ]
            .filter(Boolean)
            .join(" · ");
          return [...picture.render(width), theme.fg("dim", truncateToWidth(hints, width))];
        },
        invalidate: () => picture?.invalidate(),
        handleInput(data) {
          if (isKeyRelease(data) || lifetime.aborted) return;
          if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return close();
          if (count > 0 && matchesKey(data, "s")) return done(true);
          if (count > 1 && (matchesKey(data, Key.left) || matchesKey(data, Key.right))) {
            const next = current.index + (matchesKey(data, Key.left) ? 1 : -1);
            if (next < 0 || next >= count) return;
            try {
              current = open(next);
              tui.requestRender();
            } catch {
              ctx.ui.notify(
                `Cannot display chart ${next + 1}. Keeping the current chart.`,
                "warning",
              );
            }
          }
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
