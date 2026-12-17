import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { ChartsApi } from "../src/api.ts";

/** Sample data only. This command never reads the current session. */
export default function componentExample(pi: ExtensionAPI) {
  pi.registerCommand("chart-component", {
    description: "Embed one plot in a native Pi report",
    async handler(_args, ctx) {
      let charts: ChartsApi | undefined;
      pi.events.emit("luxass:charts:v1", (api: ChartsApi) => {
        charts = api;
      });
      if (!charts?.createComponent) return ctx.ui.notify("Load Pi Charts with component support.");
      const api = charts;
      await ctx.ui.custom<void>(async (tui, theme, keys, done) => {
        const chart = await api.createComponent(
          {
            x: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
            marks: [{ type: "bar", y: [18, 32, 27, 41, 52, 24, 37], color: "teal" }],
          },
          { theme, requestRender: () => tui.requestRender() },
        );
        return {
          render(width) {
            const lines = chart.render(Math.min(96, width), Math.min(13, tui.terminal.rows - 8));
            return [
              theme.fg("accent", theme.bold("Build activity")),
              theme.fg("muted", "Last 7 days   ·   231 builds   ·   Peak 52"),
              ...lines,
              theme.fg("dim", "Esc Close"),
            ];
          },
          handleInput(data) {
            if (keys.matches(data, "tui.select.cancel")) done();
          },
          invalidate: () => chart.invalidate(),
          dispose: () => chart.dispose(),
        };
      });
    },
  });
}
