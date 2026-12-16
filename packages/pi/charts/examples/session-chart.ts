// A standalone Pi command. No imports from Pi Charts or pi-tui.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

interface Charts {
  show?(ctx: ExtensionCommandContext, spec: unknown): Promise<boolean>;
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
      if (!tokens.length) return ctx.ui.notify("No assistant replies on this branch yet.");

      // Keep bars legible and preserve the original reply numbers on long branches.
      const start = Math.max(0, tokens.length - 60);
      const x = tokens.slice(start).map((_, i) => start + i + 1);
      const shown = await getCharts(pi)?.show?.(ctx, {
        title: `Current branch · assistant replies ${start + 1}–${tokens.length}`,
        panels: [
          { title: "Output tokens", x, marks: [{ type: "line", y: tokens.slice(start) }] },
          {
            title: "Tool calls",
            x,
            marks: [{ type: "bar", y: calls.slice(start), color: "teal" }],
          },
        ],
      });
      if (shown) return;

      const total = tokens.reduce((sum, n) => sum + n, 0);
      const tools = calls.reduce((sum, n) => sum + n, 0);
      ctx.ui.notify(`Replies: ${tokens.length} · Output tokens: ${total} · Tool calls: ${tools}`);
    },
  });
}
