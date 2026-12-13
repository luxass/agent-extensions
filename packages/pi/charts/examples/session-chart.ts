// A standalone Pi command. Pi provides pi-tui. No import from Pi Charts is needed.
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, Image, truncateToWidth } from "@earendil-works/pi-tui";

interface Charts {
  render(
    spec: unknown,
    options: { theme: Theme },
  ): Promise<{ data: string; mimeType: "image/png" }>;
}

function getCharts(pi: ExtensionAPI) {
  let charts: Charts | undefined;
  pi.events.emit("luxass:charts:v1", (api: Charts) => {
    charts = api;
  });
  return charts;
}

/** Show assistant activity on the current session branch without adding a message. */
export default function sessionChart(pi: ExtensionAPI) {
  pi.registerCommand("session-chart", {
    description: "Show output tokens and tool calls per assistant reply",
    async handler(_args, ctx) {
      const tokens: number[] = [];
      const calls: number[] = [];
      for (const entry of ctx.sessionManager.getBranch()) {
        if (entry.type !== "message" || entry.message.role !== "assistant") continue;
        tokens.push(entry.message.usage.output);
        calls.push(entry.message.content.filter((part) => part.type === "toolCall").length);
      }

      const charts = getCharts(pi);
      if (!tokens.length) return ctx.ui.notify("No assistant replies on this branch yet.");
      if (!charts || ctx.mode !== "tui" || !getCapabilities().images) {
        const total = tokens.reduce((sum, n) => sum + n, 0);
        const tools = calls.reduce((sum, n) => sum + n, 0);
        return ctx.ui.notify(
          `Replies: ${tokens.length} · Output tokens: ${total} · Tool calls: ${tools}`,
        );
      }

      // Keep bars legible and preserve the original reply numbers on long branches.
      const start = Math.max(0, tokens.length - 60);
      const x = tokens.slice(start).map((_, i) => start + i + 1);
      const image = await charts.render(
        {
          title: `Current branch · assistant replies ${start + 1}–${tokens.length}`,
          panels: [
            { title: "Output tokens", x, marks: [{ type: "line", y: tokens.slice(start) }] },
            {
              title: "Tool calls",
              x,
              marks: [{ type: "bar", y: calls.slice(start), color: "teal" }],
            },
          ],
        },
        { theme: ctx.ui.theme },
      );

      await ctx.ui.custom<void>((tui, theme, keys, done) => {
        const picture = new Image(
          image.data,
          image.mimeType,
          { fallbackColor: (text) => theme.fg("muted", text) },
          { maxWidthCells: 120, maxHeightCells: Math.max(1, tui.terminal.rows - 6) },
        );
        return {
          render: (width) => [...picture.render(width), truncateToWidth("Esc to close", width)],
          invalidate: () => picture.invalidate(),
          handleInput(data) {
            if (keys.matches(data, "tui.select.cancel")) done();
          },
        };
      });
    },
  });
}
