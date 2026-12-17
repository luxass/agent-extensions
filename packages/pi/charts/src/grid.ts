import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";

import { chartSources, chartSurface, type ChartComponent } from "./component.ts";

export interface ChartGridOptions {
  children: readonly ChartComponent[];
  columns: number;
  /** Spacing between plots in multiples of the chart font size. */
  gap?: number;
}

/** Lay out independent components in one image. Never splice terminal image sequences. */
export function createGrid({ children, columns, gap = 2 }: ChartGridOptions): ChartComponent {
  if (!Number.isInteger(columns) || columns < 1 || columns > 3)
    throw new Error("createGrid expects 1–3 columns.");
  if (!Number.isFinite(gap) || gap < 0 || gap > 8)
    throw new Error("createGrid expects a gap between 0 and 8.");
  if (!children.length || children.length > 9) throw new Error("createGrid expects 1–9 charts.");
  const plots = [...children];
  const sources = plots.map((child) => {
    const source = chartSources.get(child);
    if (!source || source.options.signal?.aborted)
      throw new Error("createGrid expects live single-chart components.");
    return source;
  });
  const panels = sources.map((source) => source.panel);
  const { options, layoutChart } = sources[0]!;
  let selected = 0;
  let focused = false;
  let disposed = false;
  let across = Math.min(columns, panels.length);
  const available = () =>
    !disposed &&
    plots.every((plot, i) => chartSources.has(plot) && !sources[i]!.options.signal?.aborted);
  const surface = chartSurface(options, (width, height) =>
    layoutChart({ panels, columns: across }, options.theme, {
      width,
      height,
      gap,
      focused: focused ? selected : undefined,
    }).toPNGSync({ scale: 1.5 }),
  );

  function refresh() {
    surface.invalidate();
    options.requestRender?.();
  }
  function setFocused(value: boolean) {
    if (!available() || focused === value) return;
    focused = value;
    refresh();
  }
  return {
    render(width, height) {
      if (!available()) return [];
      across = Math.min(columns, panels.length, Math.max(1, Math.floor(width / 36)));
      return surface.render(width, height);
    },
    setFocused,
    handleInput(data) {
      if (!available() || isKeyRelease(data)) return false;
      if (!focused) {
        if (!matchesKey(data, "enter")) return false;
        setFocused(true);
        return true;
      }
      if (matchesKey(data, "escape")) {
        setFocused(false);
        return true;
      }
      const previous = selected;
      if (matchesKey(data, "left")) selected--;
      else if (matchesKey(data, "right")) selected++;
      else if (matchesKey(data, "up")) selected -= across;
      else if (matchesKey(data, "down")) selected += across;
      else return false;
      selected = Math.max(0, Math.min(selected, panels.length - 1));
      if (previous !== selected) refresh();
      return true;
    },
    invalidate: () => surface.invalidate(),
    dispose() {
      disposed = true;
      surface.dispose();
    },
  };
}
