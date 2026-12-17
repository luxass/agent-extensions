import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

import type { DashboardPage, DashboardTab, OpenDashboard } from "./dashboard.ts";
import { clock, money, percent, plural, tokens } from "./format.ts";
import { buildTraceSpec, readTrace, type Trace, type TraceEvent } from "./trace-data.ts";

const EMPTY_TRACE = "No assistant requests or compactions on this branch yet.";

function eventRow(event: TraceEvent) {
  const time = clock(Date.parse(event.timestamp));
  if (event.kind === "compaction") {
    const where = event.after ? `after #${event.after}` : "before #1";
    return {
      label: `${time}  Compaction ${where}`,
      value: `~${tokens(event.tokensBefore)} tokens before`,
    };
  }
  const label = `${time}  #${event.number}`;
  if (event.prompt === null && event.output === null && event.cost === null) {
    return { label, value: "no usage reported", detail: event.stopReason };
  }
  const prompt = event.prompt === null ? "–" : tokens(event.prompt);
  const output = event.output === null ? "–" : tokens(event.output);
  const cost = event.cost === null ? "–" : money(event.cost);
  return {
    label,
    value: `${prompt} prompt · ${percent(event.reuse ?? undefined)} cached · ${cost}`,
    detail: `${output} output · ${event.stopReason}`,
  };
}

function eventLine(event: TraceEvent) {
  const { label, value } = eventRow(event);
  return event.kind === "request"
    ? `${label} · ${value} · ${event.stopReason}`
    : `${label} · ${value}`;
}

function traceSummary({ events, requests, peak }: Trace) {
  const counts = `${plural(requests.length, "request")} · ${plural(events.length - requests.length, "compaction")}`;
  return [
    `Active branch · ${counts}`,
    ...(peak ? [`Peak request cost: #${peak.number} · ${money(peak.cost)}`] : []),
    ...events.slice(-5).map(eventLine),
    "/trace events [request number] to inspect the branch",
  ].join("\n");
}

async function moveToEvent(ctx: ExtensionCommandContext, trace: Trace, event: TraceEvent) {
  const confirmed = await ctx.ui.confirm(
    "Move the active session to this event?",
    `${eventLine(event)}\nPi will continue from here. Later entries stay in /tree. Pi will not summarize them.`,
  );
  if (!confirmed) return undefined;
  if (!ctx.isIdle() || ctx.sessionManager.getLeafId() !== trace.leafId) {
    ctx.ui.notify(
      "Pi is busy or the branch changed. Run /trace events again when idle.",
      "warning",
    );
    return undefined;
  }
  try {
    const result = await ctx.navigateTree(event.id, { summarize: false });
    if (!result.cancelled) return "close" as const;
    ctx.ui.notify("Pi cancelled the move.");
  } catch {
    ctx.ui.notify("Could not move to this event. Try /tree when Pi is idle.", "warning");
  }
  return undefined;
}

// Pi's selector shows ten options. Leave room for both page controls.
const PAGE = 8;

async function showEvents(ctx: ExtensionCommandContext, trace: Trace, request?: number) {
  const { events, requests } = trace;
  if (request !== undefined && !requests[request - 1]) {
    ctx.ui.notify(`No request #${request} on this branch.`, "warning");
    return undefined;
  }
  let selected = request === undefined ? -1 : events.indexOf(requests[request - 1]!);
  let page = 0;
  while (true) {
    if (selected < 0) {
      const end = events.length - page * PAGE;
      const start = Math.max(0, end - PAGE);
      const rows = events
        .slice(start, end)
        .map((event, i) => `${start + i + 1}. ${eventLine(event)}`);
      const options = [...rows];
      if (start > 0) options.push("Older events");
      if (end < events.length) options.push("Newer events");
      const choice = await ctx.ui.select(
        `Active branch · events ${start + 1}–${end} of ${events.length}`,
        options,
      );
      if (!choice) return undefined;
      if (choice === "Older events") page++;
      else if (choice === "Newer events") page--;
      else selected = start + rows.indexOf(choice);
      continue;
    }

    const event = events[selected]!;
    const lines = [eventLine(event), `Entry ${stripTerminalSequences(event.id)}`];
    if (event.kind === "request") {
      lines.push(
        stripTerminalSequences(event.model),
        `Prompt ${event.prompt ?? "–"} · read ${event.cacheRead ?? "–"} · write ${event.cacheWrite ?? "–"} · output ${event.output ?? "–"}`,
      );
    } else {
      // tokensBefore is Pi's context estimate, not the measured size of either prompt.
      const before = requests[event.after - 1];
      const after = requests[event.after];
      if (before) lines.push(`Previous request #${before.number} · prompt ${before.prompt ?? "–"}`);
      if (after) lines.push(`Next request #${after.number} · prompt ${after.prompt ?? "–"}`);
    }
    const options = ["Back to events"];
    if (selected > 0) options.push("Previous event");
    if (selected + 1 < events.length) options.push("Next event");
    // Pi has no public scroll-to-message API. Avoid leaving an unfinished tool exchange.
    const canMove =
      event.id !== trace.leafId &&
      typeof ctx.navigateTree === "function" &&
      (event.kind === "compaction" || (event.stopReason === "stop" && !event.hasToolCalls));
    if (canMove) options.push("Move session here…");
    const action = await ctx.ui.select(lines.join("\n"), options);
    if (canMove && action === "Move session here…") return moveToEvent(ctx, trace, event);
    if (action === "Previous event") selected--;
    else if (action === "Next event") selected++;
    else {
      page = Math.floor((events.length - 1 - selected) / PAGE);
      selected = -1;
    }
  }
}

export function traceTab(ctx: ExtensionCommandContext): DashboardTab {
  return {
    label: "Trace",
    load(): DashboardPage {
      const trace = readTrace(ctx.sessionManager.getBranch());
      const { events, requests, peak } = trace;
      const page: DashboardPage = {
        subtitle: "Active branch",
        metrics: [
          ["Requests", String(requests.length)],
          ["Compactions", String(events.length - requests.length)],
        ],
        sections: [],
      };
      if (!events.length) return { ...page, warning: EMPTY_TRACE };
      if (peak) page.metrics.push(["Peak request cost", `#${peak.number} · ${money(peak.cost)}`]);
      page.sections.push({
        title: "Recent events",
        rows: events.slice(-PAGE).map((event) => {
          if (event.kind === "compaction" || event.prompt === null) return eventRow(event);
          return {
            label: `#${event.number}  ${tokens(event.prompt)} prompt`,
            amount: event.prompt,
            detail: `${percent(event.reuse ?? undefined)} cached · ${event.output === null ? "–" : tokens(event.output)} out`,
            value: event.cost === null ? "–" : money(event.cost),
          };
        }),
      });
      const chart = buildTraceSpec(trace);
      if (chart) {
        page.chart = chart;
        page.subtitle = "Active branch · " + chart.subtitle;
      }
      page.action = { label: "Browse events", run: () => showEvents(ctx, trace) };
      return page;
    },
  };
}

/** Register /trace for the active branch. */
export function registerTrace(pi: ExtensionAPI, open: OpenDashboard) {
  pi.registerCommand("trace", {
    description:
      "Trace prompt size, cache reuse, compactions and cost. Use /trace events [request number] for details.",
    async handler(args, ctx) {
      const command = args.trim();
      const drilldown = /^events(?:\s+(\d+))?$/.exec(command);
      if (command && !drilldown)
        return ctx.ui.notify("Usage: /trace or /trace events [request number]", "warning");

      if (!drilldown && ctx.mode === "tui") return open(ctx, "Trace");
      const trace = readTrace(ctx.sessionManager.getBranch());
      if (!trace.events.length) return ctx.ui.notify(EMPTY_TRACE);
      if (ctx.mode !== "tui") return ctx.ui.notify(traceSummary(trace));
      await showEvents(ctx, trace, drilldown?.[1] ? Number(drilldown[1]) : undefined);
    },
  });
}
