import { stripVTControlCharacters } from "node:util";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import { cacheHitRate, tokenCount, type Analysis } from "./analysis.ts";
import { money, plural } from "./format.ts";

function costBreakdown({ models, total }: Analysis) {
  const { input, output, cacheRead, cacheWrite } = total.cost;
  // Pi can report a billed total but estimate the parts from catalog prices.
  // Only substitute a token breakdown if the difference is rounding noise.
  const estimate = input + output + cacheRead + cacheWrite;
  if (models.length === 1 && Math.abs(estimate - total.cost.total) <= total.cost.total * 1e-10) {
    return {
      title: "Cost by token type",
      labels: ["Input", "Output", "Cache read", "Cache write"],
      costs: [input, output, cacheRead, cacheWrite],
    };
  }

  const top = models.slice(0, 6);
  const labels = top.map(({ model, key }) => {
    const shared = models.some((other) => other.model === model && other.key !== key);
    // Keep both the provider prefix and the version at the end of long model IDs.
    const name = stripVTControlCharacters(shared ? key : model);
    const chars = Array.from(name);
    return chars.length > 24 ? `${chars.slice(0, 12).join("")}…${chars.slice(-11).join("")}` : name;
  });
  // Truncation can hide the difference between model IDs. The rank matches the Models tab.
  if (new Set(labels).size !== labels.length) {
    for (const [i, label] of labels.entries()) labels[i] = `#${i + 1} ${label}`;
  }
  const costs = top.map((model) => model.totals.cost.total);
  const rest = models.slice(top.length);
  if (rest.length) {
    labels.push(`Other (${rest.length})`);
    costs.push(rest.reduce((sum, model) => sum + model.totals.cost.total, 0));
  }
  return { title: "Cost by model", labels, costs };
}

/** All branches, like the default Overview. Only the prompt panel is windowed. */
export function costDashboard(analysis: Analysis) {
  const { total, turns, unpriced } = analysis;
  const recent = turns.slice(-16);
  const hit = cacheHitRate(total);
  const { title, labels, costs } = costBreakdown(analysis);
  const panels = [];
  if (recent.length > 1) {
    panels.push({
      title:
        turns.length > recent.length ? `Cost by prompt · last ${recent.length}` : "Cost by prompt",
      x: recent.map((turn) => turn.index),
      yAxis: { format: "currency" },
      marks: [{ type: "bar", y: recent.map((turn) => turn.totals.cost.total), color: "blue" }],
    });
  }
  panels.push({
    title,
    horizontal: true,
    x: labels,
    yAxis: { format: "currency" },
    marks: [{ type: "bar", y: costs, color: "teal" }],
  });

  return {
    title: `Session cost · ${money(total.cost.total)}`,
    subtitle: unpriced
      ? `All branches · ${plural(unpriced, "usage record")} with zero reported cost`
      : "All branches",
    metrics: [
      {
        label: "Requests",
        value: analysis.bySource.get("assistant")?.count ?? 0,
        format: "integer",
      },
      { label: "Tokens", value: tokenCount(total), format: "compact" },
      {
        label: "Tool calls",
        value: analysis.tools.reduce((sum, tool) => sum + tool.calls, 0),
        format: "integer",
      },
      ...(hit === undefined
        ? []
        : [{ label: "Cache hit", value: Number(hit.toFixed(3)), format: "percent" }]),
    ],
    panels,
  };
}

interface Charts {
  show?(
    ctx: ExtensionContext,
    spec: ReturnType<typeof costDashboard>,
    options?: { signal?: AbortSignal },
  ): Promise<boolean>;
  render(
    spec: ReturnType<typeof costDashboard>,
    options: { theme: Theme; signal: AbortSignal },
  ): Promise<{ data: string; mimeType: "image/png" }>;
}

function getCharts(pi: ExtensionAPI) {
  let charts: Charts | undefined;
  pi.events.emit("luxass:charts:v1", (api: Charts) => {
    charts = api;
  });
  return charts;
}

/** Return false to open the existing text dialog instead. */
export async function showCostChart(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  load: () => Analysis,
) {
  if (!getCapabilities().images) {
    ctx.ui.notify("This terminal cannot show inline images. Opening the cost explorer.");
    return false;
  }
  const charts = getCharts(pi);
  if (!charts) {
    ctx.ui.notify("Install or update @luxass/pi-charts for charts. Opening the cost explorer.");
    return false;
  }
  const analysis = load();
  if (analysis.total.cost.total <= 0) {
    ctx.ui.notify("No cost to chart. Opening the cost explorer.");
    return false;
  }

  const controller = new AbortController();
  const { signal } = controller;
  const stop = pi.on("session_shutdown", () => controller.abort());
  try {
    const spec = costDashboard(analysis);
    if (charts.show) {
      const shown = await charts.show(ctx, spec, { signal });
      return signal.aborted || shown;
    }

    const image = await charts.render(spec, { theme: ctx.ui.theme, signal });
    if (signal.aborted) return true;
    // Pi overlays can slice terminal image sequences. Use the editor slot instead.
    await ctx.ui.custom<void>((tui, theme, keys, done) => {
      signal.addEventListener("abort", () => done(), { once: true });
      let picture: Image | undefined;
      let height = 0;
      return {
        render(width) {
          const rows = Math.max(1, tui.terminal.rows - 6);
          if (!picture || height !== rows) {
            height = rows;
            picture = new Image(
              image.data,
              image.mimeType,
              { fallbackColor: (text) => theme.fg("muted", text) },
              { maxWidthCells: 136, maxHeightCells: rows, imageId: picture?.getImageId() },
            );
          }
          return [
            ...picture.render(width),
            truncateToWidth(theme.fg("dim", "Esc or q to close"), width),
          ];
        },
        invalidate: () => picture?.invalidate(),
        handleInput(data) {
          if (isKeyRelease(data)) return;
          if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) done();
        },
      };
    });
    return true;
  } catch (error) {
    if (signal.aborted) return true;
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Could not display the cost chart: ${message}`, "warning");
    return false;
  } finally {
    stop();
  }
}
