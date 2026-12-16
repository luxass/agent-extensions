import { writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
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
  input: unknown,
  signal?: AbortSignal,
  source: "command" | "extension" = "extension",
) {
  signal?.throwIfAborted();
  if (ctx.mode !== "tui" || !getCapabilities().images) return false;

  const shutdown = new AbortController();
  const stop = pi.on("session_shutdown", () => shutdown.abort());
  const lifetime = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
  try {
    const chart = structuredClone(parseChart(input));
    const { renderChart } = await import("./render.ts");
    lifetime.throwIfAborted();
    const png = Buffer.from(renderChart(chart, ctx.ui.theme)).toString("base64");

    // Use the editor slot. Overlay compositing can split a terminal image sequence.
    const save = await ctx.ui.custom<boolean>((tui, theme, keys, done) => {
      const close = () => done(false);
      const hints = source === "command" ? "s save · Esc or q to close" : "Esc or q to close";
      lifetime.addEventListener("abort", close, { once: true });
      let picture: Image | undefined;
      let height = 0;
      return {
        render(width) {
          const rows = Math.max(1, tui.terminal.rows - 6);
          if (!picture || height !== rows) {
            height = rows;
            picture = new Image(
              png,
              "image/png",
              { fallbackColor: (text) => theme.fg("muted", text) },
              { maxWidthCells: 136, maxHeightCells: rows, imageId: picture?.getImageId() },
            );
          }
          return [...picture.render(width), theme.fg("dim", truncateToWidth(hints, width))];
        },
        invalidate: () => picture?.invalidate(),
        handleInput(data) {
          if (isKeyRelease(data)) return;
          if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return close();
          if (source === "command" && matchesKey(data, "s")) return done(true);
        },
        dispose: () => lifetime.removeEventListener("abort", close),
      };
    });
    if (source === "command" && save && !lifetime.aborted) await saveChart(ctx, chart, lifetime);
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
