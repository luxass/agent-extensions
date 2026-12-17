import { join, resolve } from "node:path";

import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  getAgentDir,
  type SessionEntry,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

import type { DashboardPage, DashboardTab, OpenDashboard } from "./dashboard.ts";
import { duration, money } from "./format.ts";
import { visitSessionFile } from "./session-file.ts";
import { addUsage, createUsageTotals, isPriced, tokenCount, usageRecordForEntry } from "./usage.ts";

type SavedSession = Pick<SessionInfo, "path" | "id" | "cwd" | "messageCount">;
interface Choice {
  index: number;
  option: string;
  file?: SavedSession;
}

function sessionLabel(index: number) {
  return index === 0 ? "Current" : `Saved ${index}`;
}

async function sessionChoices(ctx: ExtensionCommandContext, signal: AbortSignal) {
  const manager = ctx.sessionManager;
  const cwd = resolve(ctx.cwd);
  // In-memory sessions have no directory. Passing Pi's documented directory explicitly
  // keeps SessionManager.list from creating it when this project has no history.
  const directory =
    manager.getSessionDir() ||
    join(getAgentDir(), "sessions", `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
  const sessions = await SessionManager.list(cwd, directory, undefined, signal);
  const choices: Choice[] = [{ index: 0, option: "Current session (in memory)" }];
  const currentFile = manager.getSessionFile();
  const seen = new Set([manager.getSessionId()]);
  for (const { id, path, cwd: project, modified, name, firstMessage, messageCount } of sessions) {
    if (!project || resolve(project) !== cwd || !id || seen.has(id) || path === currentFile)
      continue;
    seen.add(id);
    const index = choices.length;
    const preview = stripTerminalSequences(name || firstMessage)
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim();
    choices.push({
      index,
      option: `${sessionLabel(index)} · ${modified.toLocaleString()} · ${truncateToWidth(preview, 52)}`,
      file: { path, id, cwd: project, messageCount },
    });
  }
  return choices;
}

async function selectSession(
  ctx: ExtensionCommandContext,
  title: string,
  choices: Choice[],
  signal: AbortSignal,
) {
  const selected = await ctx.ui.select(
    title,
    choices.map((choice) => choice.option),
    { signal },
  );
  return choices.find((choice) => choice.option === selected);
}

async function readSavedSession(session: SavedSession, signal: AbortSignal) {
  const entries: SessionEntry[] = [];
  const skipped = await visitSessionFile(
    session.path,
    (header) => {
      if (header.id !== session.id || header.cwd !== session.cwd) {
        throw new Error("Session changed since selection");
      }
      return (entry) => entries.push(entry);
    },
    signal,
  );
  // A partial history would silently bias the comparison.
  const messages = entries.filter((entry) => entry.type === "message").length;
  if (skipped || messages < session.messageCount) throw new Error("Incomplete session");
  return entries;
}

function measuredTime(durations: (number | undefined)[]) {
  if (!durations.length) return undefined;
  let sum = 0;
  for (const ms of durations) {
    if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
    sum += ms;
  }
  return sum;
}

/** Summarize all branches. Index zero is the live session, positive indices are picker positions. */
export function summarizeComparisonSession(entries: readonly SessionEntry[], index: number) {
  const total = createUsageTotals();
  let unpriced = 0;
  let attempts = 0;
  let failed = 0;
  let errors = 0;
  const requests: (number | undefined)[] = [];
  const results: (number | undefined)[] = [];
  let first: number | undefined;
  let last: number | undefined;
  for (const entry of entries) {
    const record = usageRecordForEntry(entry);
    if (record) {
      const { usage } = record;
      const values = [
        usage.cost.total,
        usage.input,
        usage.output,
        usage.cacheRead,
        usage.cacheWrite,
      ];
      if (!values.every((value) => Number.isFinite(value) && value >= 0))
        throw new Error("Invalid session usage");
      addUsage(total, usage);
      if (!isPriced(usage)) unpriced++;
    }
    if (entry.type !== "message") continue;
    const time = Date.parse(entry.timestamp);
    if (first === undefined) first = time;
    else last = time;
    const { message } = entry;
    if (message.role === "assistant") {
      requests.push(message.durationMs);
      if (message.stopReason === "error" || message.stopReason === "aborted") failed++;
      for (const part of message.content) if (part.type === "toolCall") attempts++;
    } else if (message.role === "toolResult") {
      results.push(message.durationMs);
      if (message.isError) errors++;
    }
  }
  const span = last !== undefined && first !== undefined ? last - first : NaN;
  return {
    label: sessionLabel(index),
    total: total.count ? total : undefined,
    unpriced,
    requests: requests.length,
    failed,
    attempts,
    results: results.length,
    errors,
    spanMs: span >= 0 ? span : undefined,
    requestMs: measuredTime(requests),
    toolMs: attempts === results.length ? measuredTime(results) : undefined,
  };
}

type Summary = ReturnType<typeof summarizeComparisonSession>;

function time(ms: number | undefined) {
  if (ms === undefined) return "n/a";
  return ms < 1000 ? `${ms}ms` : duration(ms);
}

function comparisonRows(left: Summary, right: Summary) {
  const rows: [string, (session: Summary) => string][] = [
    ["Recorded cost", (s) => (s.total ? money(s.total.cost.total) : "n/a")],
    ["With tokens but $0", (s) => String(s.unpriced)],
    ["Tokens incl. cache", (s) => (s.total ? tokenCount(s.total).toLocaleString("en-US") : "n/a")],
    ["Input", (s) => s.total?.input.toLocaleString("en-US") ?? "n/a"],
    ["Output", (s) => s.total?.output.toLocaleString("en-US") ?? "n/a"],
    ["Cache read", (s) => s.total?.cacheRead.toLocaleString("en-US") ?? "n/a"],
    ["Cache write", (s) => s.total?.cacheWrite.toLocaleString("en-US") ?? "n/a"],
    ["Model requests", (s) => String(s.requests)],
    ["Errors or aborts", (s) => String(s.failed)],
    ["Tool attempts", (s) => String(s.attempts)],
    ["Tool results", (s) => String(s.results)],
    ["Error results", (s) => String(s.errors)],
    ["Span incl. idle", (s) => time(s.spanMs)],
    ["Request time (sum)", (s) => time(s.requestMs)],
    ["Tool time (sum)", (s) => time(s.toolMs)],
  ];
  return rows.map(([label, value]) => ({ label, detail: value(left), value: value(right) }));
}

/** Build a Pi Charts dashboard from aggregates only. Chart durations are in seconds. */
export function buildComparisonSpec(left: Summary, right: Summary) {
  const sessions = [left, right];
  const x = sessions.map((s) => s.label);
  const metrics = sessions.flatMap((session) => {
    const times = [
      { label: "span", ms: session.spanMs },
      { label: "request sum", ms: session.requestMs },
      { label: "tool sum", ms: session.toolMs },
    ];
    return times.flatMap(({ label, ms }) =>
      ms === undefined
        ? []
        : [{ label: `${session.label} · ${label}`, value: ms / 1000, format: "duration" }],
    );
  });
  const usage = sessions.flatMap(({ label, total }) => (total ? [{ label, total }] : []));
  const panels = [];
  if (usage.length) {
    panels.push(
      {
        title: "Recorded cost (USD)",
        x: usage.map((s) => `${s.label} · ${money(s.total.cost.total)}`),
        yAxis: { format: "currency" },
        marks: [{ type: "bar", y: usage.map((s) => s.total.cost.total) }],
      },
      {
        title: "Total tokens including cache",
        x: usage.map((s) => `${s.label} · ${tokenCount(s.total).toLocaleString("en-US")}`),
        yAxis: { format: "compact" },
        barMode: "stack",
        marks: [
          { type: "bar", label: "Input", y: usage.map((s) => s.total.input) },
          { type: "bar", label: "Output", y: usage.map((s) => s.total.output) },
          { type: "bar", label: "Cache read", y: usage.map((s) => s.total.cacheRead) },
          { type: "bar", label: "Cache write", y: usage.map((s) => s.total.cacheWrite) },
        ],
      },
    );
  }
  panels.push(
    {
      title: "Model requests",
      x,
      yAxis: { format: "integer" },
      marks: [
        { type: "bar", label: "All", y: sessions.map((s) => s.requests) },
        { type: "bar", label: "Errors or aborts", color: "red", y: sessions.map((s) => s.failed) },
      ],
    },
    {
      title: "Tool calls",
      x,
      yAxis: { format: "integer" },
      marks: [
        { type: "bar", label: "Attempts", y: sessions.map((s) => s.attempts) },
        { type: "bar", label: "Results", y: sessions.map((s) => s.results) },
        { type: "bar", label: "Error results", color: "red", y: sessions.map((s) => s.errors) },
      ],
    },
  );
  const notes = ["All branches", "Span includes idle time", "Unavailable values omitted"];
  for (const s of sessions) {
    if (!s.total) notes.push(`${s.label}: no usage`);
    else if (s.unpriced) notes.push(`${s.label}: ${s.unpriced} with tokens but $0`);
  }
  return {
    title: `Session history: ${left.label} vs ${right.label} (not a benchmark)`,
    subtitle: notes.join(" · "),
    columns: 2,
    ...(metrics.length ? { metrics } : {}),
    panels,
  };
}

async function loadSummary(ctx: ExtensionCommandContext, choice: Choice, signal: AbortSignal) {
  signal.throwIfAborted();
  const entries = choice.file
    ? await readSavedSession(choice.file, signal)
    : ctx.sessionManager.getEntries();
  return summarizeComparisonSession(entries, choice.index);
}

const compareLabel = "Compare";

export function compareTab(ctx: ExtensionCommandContext, selectImmediately = true): DashboardTab {
  let picking = selectImmediately;
  const action = {
    label: "Select sessions",
    run: async () => {
      picking = true;
      return "refresh" as const;
    },
  };
  const empty: DashboardPage = {
    subtitle: "Select two sessions to compare.",
    metrics: [],
    sections: [],
    action,
  };
  return {
    label: compareLabel,
    async load(signal): Promise<DashboardPage> {
      if (!picking || !ctx.hasUI || signal.aborted) return empty;
      const sessionId = ctx.sessionManager.getSessionId();
      const isCurrent = () => !signal.aborted && ctx.sessionManager.getSessionId() === sessionId;
      try {
        const choices = await sessionChoices(ctx, signal);
        if (!isCurrent()) return empty;
        if (choices.length < 2) {
          return { ...empty, subtitle: "No other saved sessions in this project." };
        }
        const first = await selectSession(ctx, "Compare session", choices, signal);
        if (!first || !isCurrent()) return empty;
        const second = await selectSession(
          ctx,
          `Compare ${sessionLabel(first.index)} with`,
          choices.filter((choice) => choice !== first),
          signal,
        );
        if (!second || !isCurrent()) return empty;
        const left = await loadSummary(ctx, first, signal);
        if (!isCurrent()) return empty;
        const right = await loadSummary(ctx, second, signal);
        if (!isCurrent()) return empty;
        return {
          subtitle: "All branches · Not a benchmark · n/a = unavailable",
          metrics: [],
          sections: [
            {
              title: "Session history",
              columns: [left.label, right.label],
              rows: comparisonRows(left, right),
            },
          ],
          chart: buildComparisonSpec(left, right),
          action,
        };
      } catch {
        if (!isCurrent()) return empty;
        return { ...empty, warning: "Could not read the session history. Select sessions again." };
      }
    },
  };
}

export function registerCompare(pi: ExtensionAPI, open: OpenDashboard) {
  pi.registerCommand("compare", {
    description: "Compare the recorded cost and activity of two sessions in this project",
    async handler(_args, ctx) {
      if (ctx.hasUI) await open(ctx, compareLabel);
    },
  });
}
