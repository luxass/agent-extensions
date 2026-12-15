import { win32 } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

import { cacheHitRate, tokenCount } from "./analysis.ts";
import { showDashboard } from "./dashboard.ts";
import { money, percent, plural, sparkline, tokens } from "./format.ts";
import { collectInsights, type Insights } from "./insights-data.ts";

function modelLabel(name: string) {
  // Model IDs can be paths. Shorten only after grouping by the full provider and ID.
  const separator = name.indexOf("/") + 1;
  return name.slice(0, separator) + win32.basename(name.slice(separator));
}

function plainLabel(name: string) {
  const clean = stripTerminalSequences(name)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .trim();
  const width = visibleWidth(clean);
  if (width <= 24) return clean || "Unknown";
  // Clip the middle to retain model versions. truncateToWidth adds terminal reset codes.
  return `${sliceByColumn(clean, 0, 7, true)}…${sliceByColumn(clean, width - 16, 16, true)}`;
}

function rankedSpend(group: Map<string, number>, display: (name: string) => string) {
  const sorted = [...group].toSorted((a, b) => b[1] - a[1]);
  const rest = sorted.slice(6);
  const other = `Other (${rest.length})`;
  const labels = new Set(rest.length ? [other] : []);
  const rows = sorted.slice(0, 6).map(([name, cost]) => {
    const base = plainLabel(display(name));
    let label = base;
    for (let i = 2; labels.has(label); i++) label = `${base} (${i})`;
    labels.add(label);
    return { label, cost };
  });
  if (rest.length) {
    rows.push({
      label: other,
      cost: rest.reduce((sum, [, cost]) => sum + cost, 0),
    });
  }
  return rows;
}

function insightsView(report: Insights) {
  const { projectOnly, daily, total, skipped, unpriced } = report;
  const dates = [...daily.keys()];
  const days = [...daily.values()];
  const scope = projectOnly ? "Current project" : "All projects";
  const notes = [`${dates[0]} to ${dates.at(-1)} (local)`, "all branches"];
  if (unpriced) notes.push(`${unpriced} with tokens but no cost`);
  if (skipped) notes.push(`partial data: ${skipped} skipped`);
  return {
    title: `Pi insights · ${days.length} days · ${scope}`,
    subtitle: notes.join(" · "),
    dates,
    days,
    active: days.filter((day) => day.count > 0).length,
    hitRate: cacheHitRate(total),
    groups: [
      projectOnly
        ? { title: "Spend by source", rows: rankedSpend(report.sources, (name) => name) }
        : { title: "Spend by project", rows: rankedSpend(report.projects, win32.basename) },
      { title: "Spend by model", rows: rankedSpend(report.models, modelLabel) },
    ],
  };
}

/** Build a Pi Charts dashboard from aggregates only, without session paths or message text. */
export function buildInsightsSpec(report: Insights) {
  const { title, subtitle, dates, days, active, hitRate, groups } = insightsView(report);
  const { total } = report;
  const metrics = [
    { label: "Spend", value: Number(total.cost.total.toPrecision(6)), format: "currency" },
    { label: "Tokens", value: tokenCount(total), format: "compact" },
    { label: "Usage records", value: total.count, format: "integer" },
    { label: "Active days", value: active, format: "integer" },
  ];
  if (hitRate !== undefined) {
    metrics.push({ label: "Cache hit rate", value: Number(hitRate.toFixed(3)), format: "percent" });
  }
  return {
    title,
    subtitle,
    columns: 2,
    metrics,
    panels: [
      {
        title: "Daily spend",
        x: dates,
        xAxis: { format: "date" },
        yAxis: { format: "currency" },
        marks: [{ type: "bar", color: "teal", y: days.map((day) => day.cost.total) }],
      },
      {
        title: "Daily tokens",
        x: dates,
        xAxis: { format: "date" },
        yAxis: { format: "compact" },
        barMode: "stack",
        marks: [
          { type: "bar", label: "Input", y: days.map((day) => day.input) },
          { type: "bar", label: "Output", y: days.map((day) => day.output) },
          { type: "bar", label: "Cache read", y: days.map((day) => day.cacheRead) },
          { type: "bar", label: "Cache write", y: days.map((day) => day.cacheWrite) },
        ],
      },
      ...groups
        .filter((group) => group.rows.length)
        .map(({ title, rows }) => ({
          title,
          horizontal: true,
          x: rows.map((row) => row.label),
          yAxis: { format: "currency" },
          marks: [{ type: "bar", y: rows.map((row) => row.cost) }],
        })),
    ],
  };
}

function insightsText(report: Insights) {
  const { title, subtitle, dates, days, active, hitRate, groups } = insightsView(report);
  const { total } = report;
  const lines = [title, subtitle];
  if (!total.count) return [...lines, "No usage records in this range."].join("\n");
  lines.push(
    `${money(total.cost.total)} · ${plural(total.count, "usage record")} · ${plural(active, "active day")}`,
    `${tokens(tokenCount(total))} tokens · ${tokens(total.input)} in · ${tokens(total.output)} out · ${percent(hitRate)} cache hit rate`,
    `Cache: ${tokens(total.cacheRead)} read · ${tokens(total.cacheWrite)} written`,
    `Daily spend ${sparkline(
      days.map((day) => day.cost.total),
      days.length,
    )}`,
    ...days.flatMap((day, i) =>
      day.count ? [`${dates[i]}  ${money(day.cost.total)}  ${tokens(tokenCount(day))} tokens`] : [],
    ),
  );
  for (const { title, rows } of groups) {
    lines.push(`${title}: ${rows.map(({ label, cost }) => `${label} ${money(cost)}`).join(" · ")}`);
  }
  return lines.join("\n");
}

/** Look up the optional viewer on every invocation, never during extension startup. */
export function registerInsights(pi: ExtensionAPI) {
  pi.registerCommand("insights", {
    description: "Show spend and usage across local sessions: /insights [7d|30d] [project]",
    async handler(args, ctx) {
      const match = /^(?:(7d|30d)\b\s*)?(project)?$/.exec(args.trim());
      if (!match) return ctx.ui.notify("Usage: /insights [7d|30d] [project]", "warning");
      const sessionId = ctx.sessionManager.getSessionId();
      const controller = new AbortController();
      const { signal } = controller;
      const unsubscribe = pi.on("session_shutdown", () => controller.abort());
      const isCurrent = () => !signal.aborted && ctx.sessionManager.getSessionId() === sessionId;
      try {
        const days = match[1] === "30d" ? 30 : 7;
        const report = await collectInsights(ctx, days, !!match[2], new Date(), signal);
        if (!isCurrent()) return;
        if (report.total.count && (await showDashboard(pi, ctx, buildInsightsSpec(report)))) return;
        if (isCurrent()) ctx.ui.notify(insightsText(report), report.skipped ? "warning" : "info");
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        unsubscribe();
      }
    },
  });
}
