import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { analyze, tokenCount } from "../src/analysis.ts";
import { collectInsights } from "../src/insights-data.ts";
import { buildInsightsSpec, registerInsights } from "../src/insights.ts";
import { sampleSession } from "./fixtures.ts";

const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
let agentDir: string;
const cwd = "/private/work/app";
const now = new Date(2026, 2, 10, 12);
const start = new Date(2026, 2, 4).getTime();
const old = "2020-01-01T00:00:00.000Z";

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "pi-insights-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

function usage(id: string, time = now.getTime(), cost = 1) {
  return {
    type: "usage",
    kind: "pi-subagents",
    note: "private task",
    provider: "example",
    model: "mini",
    id,
    timestamp: new Date(time).toISOString(),
    parentId: null,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 60,
      cacheWrite: 10,
      totalTokens: 85,
      cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
    },
  } as const;
}

function context(entries: SessionEntry[] = [], file?: string) {
  return {
    cwd,
    mode: "tui",
    sessionManager: {
      getSessionDir: () => (file ? dirname(file) : ""),
      getSessionFile: () => file,
      getSessionId: () => "active",
      getHeader: () => ({ timestamp: now.toISOString() }),
      getEntries: () => entries,
    },
  } as unknown as ExtensionCommandContext;
}

async function save(name: string, project: string, entries: unknown[], timestamp = old) {
  const path = join(agentDir, "sessions", name);
  await mkdir(dirname(path), { recursive: true });
  const header = { type: "session", id: name, version: 3, cwd: project, timestamp };
  await writeFile(path, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n"));
  return path;
}

test("uses local calendar days through now and message times, not file or session dates", async () => {
  const message = (role: string, timestamp: number) => ({
    type: "message",
    id: `${role}-${timestamp}`,
    timestamp: old,
    message: { role, timestamp, content: [], usage: usage("x").usage },
  });
  const monthStart = new Date(2026, 1, 9).getTime();
  const path = await save("--app--/old.jsonl", cwd, [
    usage("outside month", monthStart - 1),
    usage("first of month", monthStart),
    usage("too early", start - 1),
    message("assistant", start),
    message("toolResult", start + 1),
    usage("now"),
    usage("future", now.getTime() + 1),
    { ...message("assistant", start - 1), timestamp: now.toISOString() },
    { ...message("toolResult", 0), timestamp: now.toISOString() },
  ]);
  await utimes(path, new Date(old), new Date(old));
  const week = await collectInsights(context(), 7, false, now);
  assert.deepEqual(
    [...week.daily.keys()],
    [
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ],
  );
  assert.deepEqual(
    [...week.daily.values()].map((day) => day.count),
    [2, 0, 0, 0, 0, 0, 2],
  );
  assert.equal(week.total.cost.total, 4);
  const month = await collectInsights(context(), 30, false, now);
  assert.equal(month.daily.size, 30);
  assert.equal(month.daily.get("2026-02-09")?.count, 1);
  assert.equal(month.total.count, 7);
});

test("matches /cost across branches, nested calls, agents, summaries and unpriced requests", async () => {
  const { entries, branchIds } = sampleSession();
  entries.push({
    type: "branch_summary",
    id: "summary",
    parentId: null,
    timestamp: entries[0]!.timestamp,
    fromId: "e2",
    summary: "private summary",
    usage: usage("x").usage,
  });
  const analysis = analyze(entries, branchIds);
  await save("--app--/sample.jsonl", cwd, entries);
  const report = await collectInsights(context(), 7, false, new Date(Date.UTC(2026, 11, 2)));
  assert.deepEqual(report.total, analysis.total);
  assert.equal(report.unpriced, analysis.unpriced);
  assert.equal(report.skipped, 0);
  assert.equal(report.sources.size, 6);
  assert.equal(report.sources.get("Agents"), analysis.bySource.get("agent")?.cost.total);
  const spec = buildInsightsSpec(report);
  assert.equal(spec.metrics.find((m) => m.label === "Tokens")?.value, tokenCount(analysis.total));
  assert.equal(spec.panels.length, 4);
  assert.equal(spec.panels[1]?.marks.length, 4);
  assert.doesNotMatch(JSON.stringify(spec), /private|Prompt|review|scout|Working on it|jsonl/);
});

test("uses memory instead of the active file and counts forked and copied entries once", async () => {
  const shared = usage("shared", start, 8);
  const active = join(agentDir, "custom", "active.jsonl");
  await mkdir(dirname(active));
  const stale =
    JSON.stringify({ type: "session", cwd }) + "\n" + JSON.stringify(usage("stale", start, 90));
  await writeFile(active, stale);
  await writeFile(
    join(dirname(active), "sibling.jsonl"),
    JSON.stringify({ type: "session", cwd }) + "\n" + JSON.stringify(usage("sibling")),
  );
  const ctx = context([{ ...shared, parentId: "new-parent" }, usage("unsaved")], active);
  await save("--other--/parent.jsonl", "/another/app", [shared, usage("shared", start + 1, 2)]);
  await save("--other--/copy.jsonl", "/another/app", [shared]);
  await save("--other--/independent.jsonl", "/another/app", [usage("shared", start, 3)]);
  const report = await collectInsights(ctx, 7, false, now);
  assert.equal(report.total.count, 5);
  assert.equal(report.total.cost.total, 15);
  assert.equal(report.projects.get("/another/app"), 13);
  assert.equal(report.projects.get(cwd), 2);
  const spec = buildInsightsSpec(report);
  assert.deepEqual(spec.panels[2]?.x, ["app", "app (2)"]);
  assert.deepEqual(spec.panels[2]?.marks[0]?.y, [13, 2]);
  assert.equal(spec.metrics.find((m) => m.label === "Cache hit rate")?.value, 0.75);
  assert.doesNotMatch(JSON.stringify(spec), /private|another|shared|new-parent/);
  const project = await collectInsights(ctx, 7, true, now);
  assert.equal(project.total.cost.total, 10);
  assert.equal(buildInsightsSpec(project).panels[2]?.title, "Spend by source");
  assert.equal(await readFile(active, "utf8"), stale);
});

test("ranks distinct model IDs before shortening labels and keeps the remaining spend", async () => {
  for (let i = 1; i <= 8; i++) {
    await save(`--app--/${i}.jsonl`, `/private/team-${i}/repo`, [
      { ...usage(`id-${i}`, start, i), model: `/private/model-${i}/demo\u001b[0m` },
    ]);
  }
  const report = await collectInsights(context(), 7, false, now);
  const spec = buildInsightsSpec(report);
  for (const panel of spec.panels.slice(2)) {
    assert.equal(new Set(panel.x).size, 7);
    assert.equal(panel.x.at(-1), "Other (2)");
    assert.deepEqual(panel.marks[0]?.y, [8, 7, 6, 5, 4, 3, 3]);
  }
  assert.doesNotMatch(JSON.stringify(spec), /private|team-|model-|\[0m/);
});

test("clips long project and model labels without terminal codes or lost version suffixes", async () => {
  const project = "/team/very-long-\u001b[31mproject-name-for-testing\u001b[0m";
  const model = "very-long-model-family-with-version-";
  await save("--app--/long.jsonl", project, [
    { ...usage("one", start, 2), model: `${model}4-5-20260101` },
    { ...usage("two"), model: `${model}4-5-20260202` },
  ]);
  const spec = buildInsightsSpec(await collectInsights(context(), 7, false, now));
  for (const panel of spec.panels.slice(2)) {
    for (const label of panel.x) {
      assert.match(label, /…/);
      assert.doesNotMatch(label, /\p{C}|\[31m|\[0m/u);
    }
  }
  assert.match(spec.panels[3]!.x[0]!, /4-5-20260101$/);
  assert.match(spec.panels[3]!.x[1]!, /4-5-20260202$/);
});

test("ignores linked session files, linked directories and non-regular entries", async () => {
  const root = join(agentDir, "sessions");
  const external = join(agentDir, "external");
  await mkdir(external);
  const target = join(external, "outside.jsonl");
  await writeFile(
    target,
    [JSON.stringify({ type: "session", cwd }), JSON.stringify(usage("outside"))].join("\n"),
  );
  await save("--app--/regular.jsonl", cwd, [usage("inside")]);
  await symlink(target, join(root, "--app--", "link.jsonl"));
  await mkdir(join(root, "--app--", "directory.jsonl"));
  await symlink(external, join(root, "--linked--"), "dir");
  const custom = join(agentDir, "custom");
  await symlink(external, custom, "dir");
  const ctx = context([], join(custom, "current.jsonl"));
  const report = await collectInsights(ctx, 7, false, now);
  assert.equal(report.total.count, 1);
  assert.equal(report.skipped, 1);
});

test("skips broken records, non-session files and unreadable directories without losing good rows", async () => {
  const path = await save("--app--/mixed.jsonl", cwd, [
    null,
    { type: "message" },
    { type: "custom", customType: "subagents-usage" },
    { ...usage("bad"), usage: { cost: { total: 3 } } },
    { ...usage("bad date"), timestamp: "invalid" },
    usage("valid"),
  ]);
  await writeFile(path, `\nnot JSON\n${JSON.stringify(usage("also valid"))}`, { flag: "a" });
  const bad = join(agentDir, "sessions", "--app--", "bad.jsonl");
  await writeFile(bad, JSON.stringify(usage("not a session")));
  const ctx = context([], join(bad, "missing.jsonl"));
  const report = await collectInsights(ctx, 7, false, now);
  assert.equal(report.total.count, 2);
  assert.equal(report.total.cost.total, 2);
  assert.equal(report.skipped, 8);
  assert.match(buildInsightsSpec(report).subtitle, /partial data/);
});

function insightsHost() {
  let handler: RegisteredCommand["handler"] | undefined;
  const listeners = new Set<() => void>();
  const charts: { viewer?: unknown; requests: number } = { requests: 0 };
  const notifications: string[] = [];
  registerInsights({
    on(event: string, listener: () => void) {
      assert.equal(event, "session_shutdown");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    registerCommand(name: string, command: RegisteredCommand) {
      assert.equal(name, "insights");
      handler = command.handler;
    },
    events: {
      emit(event: string, receive: (api: unknown) => void) {
        assert.equal(event, "luxass:charts:v1");
        charts.requests++;
        if (charts.viewer) receive(charts.viewer);
      },
    },
  } as unknown as ExtensionAPI);
  assert.ok(handler);
  const ctx = context([usage("live", Date.now())]);
  ctx.ui = {
    notify(text: string) {
      notifications.push(text);
    },
  } as typeof ctx.ui;
  const shutdown = () => {
    for (const listener of listeners) listener();
  };
  return { handler, ctx, charts, notifications, listeners, shutdown };
}

test("shutdown during collection cancels the command without a viewer or notification", async () => {
  const { handler, ctx, charts, notifications, listeners, shutdown } = insightsHost();
  assert.equal(listeners.size, 0);
  const pending = handler("", ctx);
  assert.equal(listeners.size, 1);
  shutdown();
  await pending;
  assert.equal(listeners.size, 0);
  assert.equal(charts.requests, 0);
  assert.deepEqual(notifications, []);
});

test("does not show stale results after a session change or shutdown in the viewer", async () => {
  const { handler, ctx, charts, notifications, listeners, shutdown } = insightsHost();
  const pending = handler("", ctx);
  ctx.sessionManager.getSessionId = () => "replacement";
  await pending;
  assert.equal(charts.requests, 0);
  charts.viewer = {
    async show() {
      shutdown();
      return false;
    },
  };
  await handler("", ctx);
  assert.equal(charts.requests, 1);
  assert.equal(listeners.size, 0);
  assert.deepEqual(notifications, []);
});

test("discovers the viewer per command and falls back on missing, old, unsupported or failed viewers", async () => {
  const { handler, ctx, charts, notifications, listeners } = insightsHost();
  await handler("90d", ctx);
  assert.match(notifications.pop()!, /Usage: \/insights/);
  await handler("", { ...ctx, sessionManager: context().sessionManager });
  assert.match(notifications.pop()!, /No usage/);
  assert.equal(charts.requests, 0);
  for (const viewer of [
    undefined,
    { render() {} },
    { show: async () => false },
    {
      show: async () => {
        throw new Error("private");
      },
    },
  ]) {
    charts.viewer = viewer;
    await handler("", ctx);
    const text = notifications.pop()!;
    assert.match(text, /7 days · All projects/);
    assert.match(text, /\$1\.00 · 1 usage record/);
    assert.match(text, /85 tokens.*75% cache hit rate/);
    assert.match(text, /Spend by model: example\/mini/);
    assert.doesNotMatch(text, /private/);
  }
  let shown: ReturnType<typeof buildInsightsSpec> | undefined;
  charts.viewer = {
    async show(context: ExtensionCommandContext, spec: ReturnType<typeof buildInsightsSpec>) {
      assert.equal(context, ctx);
      shown = spec;
      return true;
    },
  };
  await handler("30d project", ctx);
  assert.equal(charts.requests, 5);
  assert.equal(notifications.length, 0);
  assert.match(shown!.title, /30 days · Current project/);
  await handler("project", { ...ctx, mode: "rpc" });
  assert.match(notifications.pop()!, /7 days · Current project/);
  assert.equal(charts.requests, 5);
  assert.equal(listeners.size, 0);
});
