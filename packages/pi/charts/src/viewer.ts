import { setImmediate } from "node:timers/promises";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import type { ChartsApi } from "./api.ts";

type Chart = Parameters<ChartsApi["render"]>[0];

export interface ChartView {
  closed: Promise<void>;
  close(): void;
  update(spec: Chart): Promise<boolean>;
}

/** Keep the terminal image ID across frame changes and height-only resizes. */
export function chartPicture(theme: Theme) {
  let picture: Image | undefined;
  let height = 0;
  let source: string | undefined;
  return {
    render(data: string, width: number, rows: number) {
      if (!picture || height !== rows || data !== source) {
        height = rows;
        source = data;
        picture = new Image(
          data,
          "image/png",
          { fallbackColor: (text) => theme.fg("muted", text) },
          { maxWidthCells: 136, maxHeightCells: Math.max(1, rows), imageId: picture?.getImageId() },
        );
      }
      return picture.render(width);
    },
    invalidate: () => picture?.invalidate(),
  };
}

/** A single editor-slot view. Only its most recently requested frame may replace the image. */
export async function openChart(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  initial: Chart,
  render: ChartsApi["render"],
  signal?: AbortSignal,
): Promise<ChartView | undefined> {
  signal?.throwIfAborted();
  if (ctx.mode !== "tui" || !getCapabilities().images) return undefined;

  const controller = new AbortController();
  const close = () => controller.abort();
  const stop = pi.on("session_shutdown", close);
  const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const frame = (spec: Chart) => render(spec, { theme: ctx.ui.theme, signal: lifetime });
  let revision = 0;
  let refresh: (() => void) | undefined;

  try {
    let png = await frame(initial);
    lifetime.throwIfAborted();

    // Use the editor slot. Overlay compositing can split a terminal image sequence.
    const closed = ctx.ui
      .custom<void>((tui, theme, keys, done) => {
        const dismiss = () => done();
        if (lifetime.aborted) dismiss();
        else lifetime.addEventListener("abort", dismiss, { once: true });
        const picture = chartPicture(theme);
        refresh = () => tui.requestRender();
        return {
          render(width) {
            return [
              ...picture.render(png.data, width, tui.terminal.rows - 6),
              truncateToWidth(theme.fg("dim", "Esc or q to close"), width),
            ];
          },
          invalidate: picture.invalidate,
          handleInput(data) {
            if (isKeyRelease(data)) return;
            if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) close();
          },
          dispose: () => lifetime.removeEventListener("abort", dismiss),
        };
      })
      .finally(() => {
        stop();
        close();
        refresh = undefined;
      });

    return {
      closed,
      close,
      async update(spec) {
        if (lifetime.aborted) return false;
        const id = ++revision;
        // Collapse same-turn bursts before loading mpl or rasterizing any pixels.
        await setImmediate();
        if (lifetime.aborted || id !== revision) return false;
        try {
          const next = await frame(spec);
          if (lifetime.aborted || id !== revision) return false;
          png = next;
          refresh?.();
          return true;
        } catch (error) {
          if (lifetime.aborted || id !== revision) return false;
          throw error;
        }
      },
    };
  } catch (error) {
    stop();
    // Never open a fallback in the next session after shutdown interrupted the first frame.
    if (controller.signal.aborted)
      return { closed: Promise.resolve(), close, update: async () => false };
    throw error;
  }
}
