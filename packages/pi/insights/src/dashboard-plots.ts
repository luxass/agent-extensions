import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, truncateToWidth } from "@earendil-works/pi-tui";

interface Plot {
  render(width: number, height: number): readonly string[];
  invalidate(): void;
  dispose(): void;
}

interface Charts {
  createComponent?(panel: unknown, options: { theme: Theme; signal: AbortSignal }): Promise<Plot>;
  createGrid?(options: { children: Plot[]; columns: number; gap: number }): Plot;
}

export interface PlotSpec {
  title: string;
  marks: readonly unknown[];
}

/** Keep all text except axes and legends native. Only the visible pair is rasterized. */
export async function createDashboardPlots(
  pi: ExtensionAPI,
  theme: Theme,
  panels: readonly PlotSpec[],
  signal: AbortSignal,
) {
  if (!panels.length || !getCapabilities().images) return undefined;
  const plots: Plot[] = [];
  const grids = new Map<number, Plot>();
  function dispose() {
    for (const grid of grids.values()) grid.dispose();
    for (const plot of plots) plot.dispose();
    grids.clear();
    plots.length = 0;
  }
  try {
    let charts: Charts | undefined;
    pi.events.emit("luxass:charts:v1", (api: Charts) => {
      charts = api;
    });
    if (!charts?.createComponent) return undefined;
    const api = charts;
    for (const { title: _title, ...panel } of panels) {
      signal.throwIfAborted();
      plots.push(await charts.createComponent(panel, { theme, signal }));
    }
    signal.throwIfAborted();
    return {
      dispose,
      invalidate() {
        for (const grid of grids.values()) grid.invalidate();
        for (const plot of plots) plot.invalidate();
      },
      render(width: number, height: number, index: number) {
        if (width < 40 || height < 8 || !plots.length) return undefined;
        const count = width >= 76 && api.createGrid ? 2 : 1;
        const pages = Math.ceil(plots.length / count);
        const page = index % pages;
        const start = page * count;
        const children = plots.slice(start, start + count);
        try {
          let plot = children[0]!;
          if (children.length === 2 && api.createGrid) {
            plot = grids.get(start) ?? api.createGrid({ children, columns: 2, gap: 2 });
            grids.set(start, plot);
          }
          const picture = plot.render(width, height - 1);
          if (!picture.length || picture.length >= height) return undefined;
          const cell = Math.floor(width / children.length);
          const headings = children
            .map((_, i) => truncateToWidth(panels[start + i]!.title, cell, "…", true))
            .join("");
          return { lines: [theme.bold(headings), ...picture], page, pages };
        } catch {
          // A rendering failure must not take the surrounding native interface down.
          return undefined;
        }
      },
    };
  } catch {
    dispose();
    return undefined;
  }
}
