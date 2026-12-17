import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { ChartsApi } from "../src/api.ts";

/** Compare synthetic builds and timings without reading any session data. */
export default function gridExample(pi: ExtensionAPI) {
  pi.registerCommand("chart-grid", {
    description: "Embed two related plots in a build report",
    async handler(_args, ctx) {
      let charts: ChartsApi | undefined;
      pi.events.emit("luxass:charts:v1", (api: ChartsApi) => {
        charts = api;
      });
      if (!charts?.createGrid) return ctx.ui.notify("Load Pi Charts with grid support.");
      const api = charts;
      await ctx.ui.custom<void>(async (tui, theme, keys, done) => {
        const options = { theme, requestRender: () => tui.requestRender() };
        const x = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        const builds = await api.createComponent(
          {
            title: "Builds",
            x,
            barMode: "stack",
            marks: [
              { type: "bar", label: "Passed", color: "teal", y: [16, 29, 25, 37, 49, 23, 35] },
              { type: "bar", label: "Failed", color: "orange", y: [2, 3, 2, 4, 3, 1, 2] },
            ],
          },
          options,
        );
        const minutes = await api.createComponent(
          {
            title: "Build time (minutes)",
            x,
            marks: [
              { type: "line", label: "p95", color: "blue", y: [14, 11, 12, 8, 7, 9, 6] },
              { type: "line", label: "Median", color: "teal", y: [8, 6, 7, 5, 4, 5, 3] },
            ],
          },
          options,
        );
        const grid = api.createGrid({ children: [builds, minutes], columns: 2, gap: 2 });
        return {
          render(width) {
            return [
              theme.fg("accent", theme.bold("Continuous integration")),
              theme.fg("muted", "Last 7 days   ·   231 builds   ·   Fastest day: Sunday"),
              ...grid.render(
                Math.min(112, width),
                Math.min(width < 72 ? 24 : 14, tui.terminal.rows - 8),
              ),
              theme.fg("dim", "Enter Focus   ← → Switch plot   Esc Back"),
            ];
          },
          handleInput(data) {
            if (!grid.handleInput(data) && keys.matches(data, "tui.select.cancel")) done();
          },
          invalidate: () => grid.invalidate(),
          dispose() {
            grid.dispose();
            builds.dispose();
            minutes.dispose();
          },
        };
      });
    },
  });
}
