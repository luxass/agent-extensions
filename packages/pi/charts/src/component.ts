import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  getCellDimensions,
  Image,
  isKeyRelease,
  matchesKey,
} from "@earendil-works/pi-tui";

import type { layoutChart as layoutPlot } from "./render.ts";
import { parseChart, type Panel } from "./spec.ts";

export interface ChartComponentOptions {
  theme?: Theme;
  requestRender?: () => void;
  signal?: AbortSignal;
}

export interface ChartComponent {
  /** Return complete terminal image rows, or no rows when the caller should use native text. */
  render(width: number, height: number): readonly string[];
  handleInput(data: string): boolean;
  setFocused(focused: boolean): void;
  invalidate(): void;
  dispose(): void;
}

/** One cached terminal image. Pi's TUI removes its placements when the rows disappear. */
export function chartSurface(
  options: ChartComponentOptions,
  rasterize: (width: number, height: number, focused: boolean) => Uint8Array,
): ChartComponent {
  let focused = false;
  let disposed = false;
  let key = "";
  let image: Image | undefined;
  function invalidate() {
    key = "";
    image?.invalidate();
  }
  function dispose() {
    disposed = true;
    image = undefined;
    options.signal?.removeEventListener("abort", dispose);
  }
  function setFocused(value: boolean) {
    if (disposed || value === focused) return;
    focused = value;
    invalidate();
    options.requestRender?.();
  }
  options.signal?.throwIfAborted();
  options.signal?.addEventListener("abort", dispose, { once: true });
  return {
    render(width, height) {
      const protocol = getCapabilities().images;
      if (
        disposed ||
        !protocol ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 4 ||
        height < 1
      )
        return [];
      const cell = getCellDimensions();
      const next = [protocol, width, height, cell.widthPx, cell.heightPx].join(":");
      if (!image || next !== key) {
        // Use the terminal aspect ratio, not its Retina scale, for legible tick labels.
        const w = Math.min(2000, (width - 2) * 10);
        const h = Math.min(1600, Math.round((height * 10 * cell.heightPx) / cell.widthPx));
        const data = Buffer.from(rasterize(w, h, focused)).toString("base64");
        image = new Image(
          data,
          "image/png",
          { fallbackColor: () => "" },
          { maxWidthCells: width, maxHeightCells: height, imageId: image?.getImageId() },
        );
        key = next;
      }
      const lines = image.render(width);
      return lines.length <= height && lines.some(Boolean) ? lines : [];
    },
    setFocused,
    handleInput(data) {
      if (disposed || isKeyRelease(data)) return false;
      if (!focused && matchesKey(data, "enter")) setFocused(true);
      else if (focused && matchesKey(data, "escape")) setFocused(false);
      else return false;
      return true;
    },
    invalidate,
    dispose,
  };
}

/** Validate and snapshot one plot, then load the renderer once before synchronous TUI rendering. */
export async function createComponent(
  input: Panel,
  options: ChartComponentOptions = {},
): Promise<ChartComponent> {
  options.signal?.throwIfAborted();
  const panel = parseChart(input);
  if ("panels" in panel) throw new Error("createComponent expects one chart, not a dashboard.");
  const snapshot = structuredClone(panel);
  const { layoutChart } = await import("./render.ts");
  const surface = chartSurface(options, (width, height, focused) =>
    layoutChart({ panels: [snapshot] }, options.theme, {
      width,
      height,
      focused: focused ? 0 : undefined,
    }).toPNGSync({ scale: 1.5 }),
  );
  const component = {
    ...surface,
    dispose() {
      chartSources.delete(component);
      surface.dispose();
    },
  };
  chartSources.set(component, { panel: snapshot, options, layoutChart });
  return component;
}

// Compose original plots, not terminal escape sequences. A grid is never a valid child.
export const chartSources = new WeakMap<
  ChartComponent,
  {
    panel: Panel;
    options: ChartComponentOptions;
    layoutChart: typeof layoutPlot;
  }
>();
