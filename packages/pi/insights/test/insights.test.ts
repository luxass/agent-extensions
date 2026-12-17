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

import { analyze, tokenCount } from "../../cost-explorer/src/analysis.ts";
import { sampleSession } from "../../cost-explorer/test/fixtures.ts";
import { collectInsights } from "../src/insights-data.ts";
import { buildInsightsSpec, historyTabs, registerInsights } from "../src/insights.ts";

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

function context(entries: SessionEntry[] = [], file?: string, recordedCwd = cwd) {
  return {
    cwd,
    mode: "tui",
    sessionManager: {
      getSessionDir: () => (file ? dirname(file) : ""),
      getSessionFile: () => file,
      getSessionId: () => "active",
      getHeader: () => ({ cwd: recordedCwd, timestamp: now.toISOString() }),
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

test("a working directory override does not move recorded spend between projects", async () => {
  const ctx = context([usage("resumed")], undefined, "/original");
  const report = await collectInsights(ctx, 7, false, now);
  assert.equal(report.projects.get("/original"), 1);
  assert.equal((await collectInsights(ctx, 7, true, now)).total.count, 0);
});

test("providers with matching basenames retain distinct spend without exposing paths", async () => {
  const ctx = context([
    { ...usage("a", start, 8), provider: "team-a/openai" },
    { ...usage("b", start, 3), provider: "team-b/openai" },
  ]);
  const spec = buildInsightsSpec(await collectInsights(ctx, 7, false, now));
  const models = spec.panels.find((panel) => panel.title === "Spend by model");
  assert.deepEqual(models?.marks[0]?.y, [8, 3]);
  assert.deepEqual(models?.x, ["openai/mini", "openai/mini (2)"]);
  assert.doesNotMatch(JSON.stringify(spec), /team-/);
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

test("history tabs share one scan until refresh and keep skipped data out of the totals", async () => {
  const ctx = context([
    {
      ...usage("live", Date.now(), 1097.41),
      usage: { ...usage("live", Date.now(), 1097.41).usage, cacheRead: 1_970_200_000 },
    },
    usage("", Date.now()),
  ]);
  const tabs = historyTabs(ctx, { days: 7, projectOnly: false });
  assert.deepEqual(
    tabs.map((tab) => tab.label),
    ["Overview", "Projects", "Models"],
  );
  const { signal } = new AbortController();
  const overview = await tabs[0]!.load(signal);
  assert.match(overview.warning!, /1 skipped/);
  assert.deepEqual(overview.metrics.slice(0, 2), [
    ["Total spend", "$1,097.41"],
    ["Tokens", "1.97B"],
  ]);
  assert.equal(overview.sections[0]!.rows.length, 7);
  assert.deepEqual(
    overview.chart?.panels.map((panel) => panel.title),
    ["Daily spend", "Daily tokens"],
  );
  assert.equal(overview.replacedSections, 1);
  ctx.sessionManager.getEntries = () => [];
  const models = await tabs[2]!.load(signal);
  assert.equal(models.sections[0]!.rows[0]!.label, "example/mini");
  assert.doesNotMatch(JSON.stringify(models.chart), /private/);
  tabs[1]!.invalidate?.();
  assert.match((await tabs[0]!.load(signal)).sections[0]!.title, /No usage/);
});

test("detailed rankings include entries grouped under Other in Overview", async () => {
  const ctx = context(
    Array.from({ length: 15 }, (_, i) => ({
      ...usage(String(i), Date.now(), i + 1),
      model: "m" + i,
    })),
  );
  const tabs = historyTabs(ctx, { days: 30, projectOnly: true });
  assert.equal(tabs[1]!.label, "Sources");
  const { signal } = new AbortController();
  assert.equal((await tabs[0]!.load(signal)).sections[2]!.rows.length, 7);
  const models = await tabs[2]!.load(signal);
  assert.equal(models.sections[0]!.rows.length, 15);
  assert.equal(models.sections[0]!.rows[0]!.label, "example/m14");
});

test("/insights validates the requested scope and opens Overview", async () => {
  let handler: RegisteredCommand["handler"] | undefined;
  const notices: string[] = [];
  const calls: unknown[] = [];
  const ctx = context();
  ctx.ui = {
    notify(message: string) {
      notices.push(message);
    },
  } as typeof ctx.ui;
  registerInsights(
    {
      registerCommand(name: string, command: RegisteredCommand) {
        assert.equal(name, "insights");
        handler = command.handler;
      },
    } as unknown as ExtensionAPI,
    async (_ctx, tab, scope) => {
      calls.push([tab, scope]);
    },
  );
  assert.ok(handler);
  await handler("90d", ctx);
  assert.match(notices[0]!, /Usage/);
  await handler("30d project", ctx);
  assert.deepEqual(calls, [["Overview", { days: 30, projectOnly: true }]]);
});
