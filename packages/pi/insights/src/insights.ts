import { win32 } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

import type { DashboardPage, DashboardTab } from "./dashboard.ts";
import { money, percent, tokens } from "./format.ts";
import { collectInsights, type Insights } from "./insights-data.ts";
import { cacheHitRate, tokenCount } from "./usage.ts";

function plainLabel(name: string) {
  const clean = stripTerminalSequences(name)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .trim();
  const width = visibleWidth(clean);
  if (width <= 24) return clean || "Unknown";
  // Clip the middle to retain model versions. truncateToWidth adds terminal reset codes.
  return `${sliceByColumn(clean, 0, 7, true)}…${sliceByColumn(clean, width - 16, 16, true)}`;
}

function rankedSpend(group: Map<string, number>, display: (name: string) => string, limit = 6) {
  const sorted = [...group].toSorted((a, b) => b[1] - a[1]);
  const rest = sorted.slice(limit);
  const other = `Other (${rest.length})`;
  const labels = new Set(rest.length ? [other] : []);
  const rows = sorted.slice(0, limit).map(([name, cost]) => {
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

function insightsView(report: Insights, limit = 6) {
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
        ? { title: "Spend by source", rows: rankedSpend(report.sources, (name) => name, limit) }
        : { title: "Spend by project", rows: rankedSpend(report.projects, win32.basename, limit) },
      {
        title: "Spend by model",
        rows: rankedSpend(report.models, (key) => report.modelLabels.get(key)!, limit),
      },
    ],
  };
}

/** Build a Pi Charts dashboard from aggregates only, without session paths or message text. */
export function buildInsightsSpec(report: Insights) {
  const { title, subtitle, dates, days, active, hitRate, groups } = insightsView(report);
  const { total } = report;
  const axis =
    days.length === 7
      ? { x: dates.map((date) => date.slice(-2)) }
      : { x: dates, xAxis: { format: "date" } };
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
        ...axis,
        yAxis: { format: "currency" },
        marks: [{ type: "bar", color: "teal", y: days.map((day) => day.cost.total) }],
      },
      {
        title: "Daily tokens",
        ...axis,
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

export interface HistoryScope {
  days: 7 | 30;
  projectOnly: boolean;
}

function historyPage(report: Insights, groupIndex?: number): DashboardPage {
  const overview = groupIndex === undefined;
  const { dates, days, active, groups, hitRate } = insightsView(report, overview ? 6 : Infinity);
  const { total, skipped, unpriced } = report;
  const scope = report.projectOnly ? "Current project" : "All projects";
  const subtitle = `${days.length} days · ${scope} · ${dates[0]} – ${dates.at(-1)} · All branches`;
  const warnings = [];
  if (skipped) warnings.push(`Partial data · ${skipped} skipped`);
  if (unpriced)
    warnings.push(`${unpriced.toLocaleString("en-US")} records with tokens but no reported cost`);
  const page: DashboardPage = {
    subtitle,
    metrics: [],
    sections: [],
    warning: warnings.join("   ") || undefined,
  };
  if (!total.count) {
    page.sections.push({ title: "No usage records in this range.", rows: [] });
    return page;
  }
  const metrics: DashboardPage["metrics"] = [
    ["Total spend", money(total.cost.total)],
    ["Tokens", tokens(tokenCount(total))],
    ["Cache hit", percent(hitRate)],
    ["Active days", `${active} / ${days.length}`],
    ["Records", total.count.toLocaleString("en-US")],
  ];
  page.metrics = metrics;
  if (overview) {
    // Only the trends need graphics. Keep the rankings and dollar amounts native.
    page.chart = { panels: buildInsightsSpec(report).panels.slice(0, 2) };
    page.replacedSections = 1;
    page.sections.push({
      title: "Daily spend",
      columns: ["Tokens", "Cost"],
      rows: days.map((day, i) => ({
        label: new Date(dates[i]! + "T12:00:00").toLocaleDateString("en-US", {
          month: "short",
          day: "2-digit",
        }),
        value: money(day.cost.total),
        amount: day.cost.total,
        detail: tokens(tokenCount(day)),
      })),
    });
  }
  for (const [index, group] of groups.entries()) {
    if (!overview && index !== groupIndex) continue;
    page.sections.push({
      title: group.title,
      pair: overview && index === 0,
      rows: group.rows.map(({ label, cost }) => ({
        label,
        amount: cost,
        value: money(cost),
        detail: !overview && total.cost.total ? percent(cost / total.cost.total) : undefined,
      })),
    });
    if (!overview && group.rows.length) {
      // Keep rankings readable even when hundreds of projects are present.
      const rows = group.rows.slice(0, 12);
      const plot = {
        title: group.title + (group.rows.length > rows.length ? " · Top 12" : ""),
        horizontal: true,
        x: rows.map((row) => row.label),
        yAxis: { format: "currency" },
        marks: [{ type: "bar", color: "teal", y: rows.map((row) => row.cost) }],
      };
      page.chart = { panels: [plot] };
    }
  }
  if (overview) {
    page.sections.push({
      title: "Token breakdown",
      rows: (
        [
          ["Input", total.input],
          ["Output", total.output],
          ["Cache read", total.cacheRead],
          ["Cache write", total.cacheWrite],
        ] as const
      ).map(([label, amount]) => ({
        label,
        value: tokens(amount),
        amount,
      })),
    });
  }
  return page;
}

/** All history tabs share one scan. Opening Trace or Compare alone never scans other projects. */
export function historyTabs(ctx: ExtensionCommandContext, scope: HistoryScope): DashboardTab[] {
  let snapshot: Insights | undefined;
  return ["Overview", scope.projectOnly ? "Sources" : "Projects", "Models"].map((label, index) => ({
    label,
    invalidate() {
      snapshot = undefined;
    },
    async load(signal) {
      snapshot ??= await collectInsights(ctx, scope.days, scope.projectOnly, new Date(), signal);
      return historyPage(snapshot, index ? index - 1 : undefined);
    },
  }));
}

export function registerInsights(
  pi: ExtensionAPI,
  open: (ctx: ExtensionCommandContext, tab: string, scope: HistoryScope) => Promise<void>,
) {
  pi.registerCommand("insights", {
    description: "Show spend and usage across local sessions: /insights [7d|30d] [project]",
    async handler(args, ctx) {
      const match = /^(?:(7d|30d)\b\s*)?(project)?$/.exec(args.trim());
      if (!match) return ctx.ui.notify("Usage: /insights [7d|30d] [project]", "warning");
      await open(ctx, "Overview", { days: match[1] === "30d" ? 30 : 7, projectOnly: !!match[2] });
    },
  });
}
