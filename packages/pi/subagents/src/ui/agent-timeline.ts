import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import type { SubagentManager, SubagentRecord } from "../manager.ts";
import { cleanSubagentText, subagentStatusLabel } from "./agent-status.ts";
import { cutPlainText } from "./text-layout.ts";

const MAX_TIMELINE_RUNS = 12;

interface Charts {
  show?(ctx: ExtensionCommandContext, spec: unknown): Promise<boolean>;
}

function timedRun(record: SubagentRecord, now: number) {
  const start = record.startedAt;
  if (record.status === "queued" || start == null || !Number.isSafeInteger(start)) return undefined;
  const active = record.status === "running" || record.status === "stopping";
  const end = active ? now : record.endedAt;
  if (end == null || !Number.isSafeInteger(end) || end < start) return undefined;
  return { record, start, end };
}

function timelineSnapshot(manager: SubagentManager, now: number) {
  const runs = manager.timelineRuns();
  const queued = runs.filter((record) => record.status === "queued").length;
  const waiting = queued ? ` · ${queued} queued` : "";
  const timed = runs
    .flatMap((record) => timedRun(record, now) ?? [])
    .toSorted((a, b) => a.start - b.start);
  const shown = timed.slice(-MAX_TIMELINE_RUNS);
  const first = shown[0];
  if (!first) return `No timed agent runs in this session${waiting}.`;

  const scope = shown.length < timed.length ? `latest ${shown.length} of ` : "";
  const title = `Session snapshot · ${scope}${timed.length} timed run${timed.length === 1 ? "" : "s"}${waiting}`;
  const start = shown.map((run) => (run.start - first.start) / 1000);
  const end = shown.map((run) => (run.end - first.start) / 1000);
  const labels = shown.map(({ record, start, end }, index) => {
    const name = cutPlainText(cleanSubagentText(record.name), 20);
    // Two long names can have the same visible prefix.
    const task = name === record.name ? name : `${index + 1}. ${name}`;
    return `${task} #${record.run} · ${subagentStatusLabel(record)} · ${(end - start) / 1000}s`;
  });

  const wall = Math.max(...end);
  const sum = shown.reduce((ms, run) => ms + (run.end - run.start), 0) / 1000;
  const tokens = shown.reduce((total, { record }) => total + (record.tokens?.total ?? 0), 0);
  const metrics = [
    { label: "Wall time", value: wall, format: "duration" },
    { label: "Summed run time", value: sum, format: "duration" },
  ];
  if (tokens > 0 && Number.isSafeInteger(tokens)) {
    metrics.push({ label: "Reported tokens", value: tokens, format: "integer" });
  }
  // Native usage identifies the task but not its run. Never apportion the session cost to lanes.
  const cost = manager.hasAgentUsage() ? manager.agentCost() : undefined;
  if (cost !== undefined && Number.isFinite(cost) && cost >= 0) {
    metrics.push({
      label: "Session agent cost",
      value: Number(cost.toPrecision(6)),
      format: "currency",
    });
  }

  const panel = {
    title: "Agent timeline",
    horizontal: true,
    x: labels,
    yAxis: { format: "duration" },
    marks: [{ type: "interval", start, end, color: "teal" }],
  } as const;
  return { title, metrics, panels: [panel] } as const;
}

async function showTimelineChart(pi: ExtensionAPI, ctx: ExtensionCommandContext, spec: unknown) {
  try {
    let charts: Charts | undefined;
    pi.events.emit("luxass:charts:v1", (api: Charts) => {
      charts = api;
    });
    return (await charts?.show?.(ctx, spec)) === true;
  } catch {
    // Older renderers can reject interval marks. Keep the same snapshot for the text view.
    return false;
  }
}

/** Shows one snapshot of session runs. Pi Charts owns its own screen until show resolves. */
export async function openSubagentTimeline(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  manager: SubagentManager,
): Promise<void> {
  if (ctx.signal?.aborted) return;
  const snapshot = timelineSnapshot(manager, Date.now());
  if (typeof snapshot === "string") return ctx.ui.notify(snapshot, "info");

  let closed = false;
  let closeText: (() => void) | undefined;
  const unsubscribe = pi.on("session_shutdown", () => {
    closed = true;
    closeText?.();
  });
  try {
    if (await showTimelineChart(pi, ctx, snapshot)) return;
    if (closed || ctx.signal?.aborted) return;

    const [panel] = snapshot.panels;
    const { start, end } = panel.marks[0];
    const totals = snapshot.metrics.map(({ label, value, format }) => {
      if (format === "currency") return `${label}: $${value}`;
      return `${label}: ${value}${format === "duration" ? "s" : ""}`;
    });
    await ctx.ui.custom<void>((_tui, theme, keys, done) => {
      closeText = done;
      const text = new Text(
        [
          theme.fg("accent", theme.bold(panel.title)),
          snapshot.title,
          totals.join(" · "),
          "",
          ...panel.x.map((label, i) => `${start[i]}s–${end[i]}s  ${label}`),
          theme.fg("dim", "Esc Close"),
        ].join("\n"),
        1,
        0,
      );
      return {
        render: (width) => text.render(width),
        invalidate: () => text.invalidate(),
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel")) done();
        },
      };
    });
  } finally {
    unsubscribe();
  }
}
