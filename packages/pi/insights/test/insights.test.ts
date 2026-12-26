import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { analyze, tokenCount } from "../../cost-explorer/src/analysis.ts";
import { sampleSession } from "../../cost-explorer/test/fixtures.ts";
import { collectInsights } from "../src/insights-data.ts";
import { buildInsightsSpec, historyTabs, registerInsights } from "../src/insights.ts";

let agentDir: string;
const cwd = "/private/work/app";
const now = new Date(2026, 2, 10, 12);
const start = new Date(2026, 2, 4).getTime();
const old = "2020-01-01T00:00:00.000Z";

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "pi-insights-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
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

async function save(name: string, project: string, entries: unknown[]) {
  const path = join(agentDir, "sessions", name);
  await mkdir(dirname(path), { recursive: true });
  const header = { type: "session", id: name, version: 3, cwd: project, timestamp: old };
  await writeFile(path, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n"));
  return path;
}

it("uses local calendar days through now and message times, not file or session dates", async () => {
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
  expect([...week.daily.keys()]).toStrictEqual([
    "2026-03-04",
    "2026-03-05",
    "2026-03-06",
    "2026-03-07",
    "2026-03-08",
    "2026-03-09",
    "2026-03-10",
  ]);
  expect([...week.daily.values()].map((day) => day.count)).toStrictEqual([2, 0, 0, 0, 0, 0, 2]);
  expect(week.total.cost.total).toBe(4);
  const month = await collectInsights(context(), 30, false, now);
  expect(month.daily.size).toBe(30);
  expect(month.daily.get("2026-02-09")?.count).toBe(1);
  expect(month.total.count).toBe(7);
});

it("matches /cost across branches, nested calls, agents, summaries and unpriced requests", async () => {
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
  expect(report.total).toStrictEqual(analysis.total);
  expect(report.unpriced).toBe(analysis.unpriced);
  expect(report.skipped).toBe(0);
  expect(report.sources.size).toBe(6);
  expect(report.sources.get("Agents")).toBe(analysis.bySource.get("agent")?.cost.total);
  const spec = buildInsightsSpec(report);
  expect(spec.metrics.find((m) => m.label === "Tokens")?.value).toBe(tokenCount(analysis.total));
  expect(spec.panels).toHaveLength(4);
  expect(spec.panels[1]?.marks.length).toBe(4);
  expect(JSON.stringify(spec)).not.toMatch(/private|Prompt|review|scout|Working on it|jsonl/);
});

it("uses memory instead of the active file and counts forked and copied entries once", async () => {
  const shared = usage("shared", start, 8);
  const active = join(agentDir, "custom", "active.jsonl");
  await mkdir(dirname(active));
  const header = JSON.stringify({ type: "session", cwd });
  const stale = `${header}\n${JSON.stringify(usage("stale", start, 90))}`;
  const sibling = `${header}\n${JSON.stringify(usage("sibling"))}`;
  await writeFile(active, stale);
  await writeFile(join(dirname(active), "sibling.jsonl"), sibling);
  const ctx = context([{ ...shared, parentId: "new-parent" }, usage("unsaved")], active);
  await save("--other--/parent.jsonl", "/another/app", [shared, usage("shared", start + 1, 2)]);
  await save("--other--/copy.jsonl", "/another/app", [shared]);
  await save("--other--/independent.jsonl", "/another/app", [usage("shared", start, 3)]);
  const report = await collectInsights(ctx, 7, false, now);
  expect(report.total.count).toBe(5);
  expect(report.total.cost.total).toBe(15);
  expect(report.projects.get("/another/app")).toBe(13);
  expect(report.projects.get(cwd)).toBe(2);
  const spec = buildInsightsSpec(report);
  expect(spec.panels[2]?.x).toStrictEqual(["app", "app (2)"]);
  expect(spec.panels[2]?.marks[0]?.y).toStrictEqual([13, 2]);
  expect(spec.metrics.find((m) => m.label === "Cache hit rate")?.value).toBe(0.75);
  expect(JSON.stringify(spec)).not.toMatch(/private|another|shared|new-parent/);
  const project = await collectInsights(ctx, 7, true, now);
  expect(project.total.cost.total).toBe(10);
  expect(buildInsightsSpec(project).panels[2]?.title).toBe("Spend by source");
  expect(await readFile(active, "utf8")).toBe(stale);
});

it("a working directory override does not move recorded spend between projects", async () => {
  const ctx = context([usage("resumed")], undefined, "/original");
  const report = await collectInsights(ctx, 7, false, now);
  expect(report.projects.get("/original")).toBe(1);
  expect((await collectInsights(ctx, 7, true, now)).total.count).toBe(0);
});

it("providers with matching basenames retain distinct spend without exposing paths", async () => {
  const ctx = context([
    { ...usage("a", start, 8), provider: "team-a/openai" },
    { ...usage("b", start, 3), provider: "team-b/openai" },
  ]);
  const spec = buildInsightsSpec(await collectInsights(ctx, 7, false, now));
  const models = spec.panels.find((panel) => panel.title === "Spend by model");
  expect(models?.marks[0]?.y).toStrictEqual([8, 3]);
  expect(models?.x).toStrictEqual(["openai/mini", "openai/mini (2)"]);
  expect(JSON.stringify(spec)).not.toMatch(/team-/);
});

it("ranks distinct model IDs before shortening labels and keeps the remaining spend", async () => {
  for (let i = 1; i <= 8; i++) {
    await save(`--app--/${i}.jsonl`, `/private/team-${i}/repo`, [
      { ...usage(`id-${i}`, start, i), model: `/private/model-${i}/demo\u001b[0m` },
    ]);
  }
  const report = await collectInsights(context(), 7, false, now);
  const spec = buildInsightsSpec(report);
  const rankings = spec.panels.slice(2);
  expect(rankings.map((panel) => panel.title)).toStrictEqual([
    "Spend by project",
    "Spend by model",
  ]);
  for (const panel of rankings) {
    expect(new Set(panel.x).size).toBe(7);
    expect(panel.x.at(-1)).toBe("Other (2)");
    expect(panel.marks[0]?.y).toStrictEqual([8, 7, 6, 5, 4, 3, 3]);
  }
  expect(JSON.stringify(spec)).not.toMatch(/private|team-|model-|\[0m/);
});

it("clips long project and model labels without terminal codes or lost version suffixes", async () => {
  const project = "/team/very-long-\u001b[31mproject-name-for-testing\u001b[0m";
  const model = "very-long-model-family-with-version-";
  await save("--app--/long.jsonl", project, [
    { ...usage("one", start, 2), model: `${model}4-5-20260101` },
    { ...usage("two"), model: `${model}4-5-20260202` },
  ]);
  const spec = buildInsightsSpec(await collectInsights(context(), 7, false, now));
  for (const panel of spec.panels.slice(2)) {
    for (const label of panel.x) {
      expect(label).toMatch(/…/);
      expect(label).not.toMatch(/\p{C}|\[31m|\[0m/u);
    }
  }
  expect(spec.panels[3]!.x[0]!).toMatch(/4-5-20260101$/);
  expect(spec.panels[3]!.x[1]!).toMatch(/4-5-20260202$/);
});

it("ignores linked session files, linked directories and non-regular entries", async () => {
  const root = join(agentDir, "sessions");
  const external = join(agentDir, "external");
  await mkdir(external);
  const target = join(external, "outside.jsonl");
  await writeFile(
    target,
    [JSON.stringify({ type: "session", cwd }), JSON.stringify(usage("outside", start, 90))].join(
      "\n",
    ),
  );
  await save("--app--/regular.jsonl", cwd, [usage("inside")]);
  await symlink(target, join(root, "--app--", "link.jsonl"));
  await mkdir(join(root, "--app--", "directory.jsonl"));
  await symlink(external, join(root, "--linked--"), "dir");
  const custom = join(agentDir, "custom");
  await symlink(external, custom, "dir");
  const ctx = context([], join(custom, "current.jsonl"));
  const report = await collectInsights(ctx, 7, false, now);
  expect(report.total.count).toBe(1);
  expect(report.total.cost.total).toBe(1);
  expect(report.skipped).toBe(1);
});

it("skips broken records, non-session files and unreadable directories without losing good rows", async () => {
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
  expect(report.total.count).toBe(2);
  expect(report.total.cost.total).toBe(2);
  expect(report.skipped).toBe(8);
  expect(buildInsightsSpec(report).subtitle).toMatch(/partial data/);
});

it("history tabs share one scan until refresh and keep skipped data out of the totals", async () => {
  const live = usage("live", Date.now(), 1097.41);
  const ctx = context([
    { ...live, usage: { ...live.usage, cacheRead: 1_970_200_000 } },
    usage("", Date.now()),
  ]);
  const tabs = historyTabs(ctx, { days: 7, projectOnly: false });
  expect(tabs.map((tab) => tab.label)).toStrictEqual(["Overview", "Projects", "Models"]);
  const { signal } = new AbortController();
  const overview = await tabs[0]!.load(signal);
  expect(overview.warning!).toMatch(/1 skipped/);
  expect(overview.metrics.slice(0, 2)).toStrictEqual([
    ["Total spend", "$1,097.41"],
    ["Tokens", "1.97B"],
  ]);
  expect(overview.sections[0]!.rows).toHaveLength(7);
  expect(overview.chart?.panels.map((panel) => panel.title)).toStrictEqual([
    "Daily spend",
    "Daily tokens",
  ]);
  expect(overview.replacedSections).toBe(1);
  ctx.sessionManager.getEntries = () => [];
  const models = await tabs[2]!.load(signal);
  expect(models.sections[0]!.rows[0]!.label).toBe("example/mini");
  expect(JSON.stringify(models.chart)).not.toMatch(/private/);
  tabs[1]!.invalidate?.();
  expect((await tabs[0]!.load(signal)).sections[0]!.title).toMatch(/No usage/);
});

it("detailed rankings include entries grouped under Other in Overview", async () => {
  const ctx = context(
    Array.from({ length: 15 }, (_, i) => ({
      ...usage(String(i), Date.now(), i + 1),
      model: "m" + i,
    })),
  );
  const tabs = historyTabs(ctx, { days: 30, projectOnly: true });
  expect(tabs[1]!.label).toBe("Sources");
  const { signal } = new AbortController();
  const overview = await tabs[0]!.load(signal);
  expect(overview.sections[2]!.rows).toHaveLength(7);
  expect(overview.sections[2]!.rows.at(-1)).toMatchObject({ label: "Other (9)", amount: 45 });
  const models = await tabs[2]!.load(signal);
  const rows = models.sections[0]!.rows;
  expect(rows).toHaveLength(15);
  expect(rows[0]!.label).toBe("example/m14");
  expect(rows.at(-1)).toMatchObject({ label: "example/m0", amount: 1 });
  expect(models.chart?.panels[0]?.marks[0]).toMatchObject({
    y: [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4],
  });
});

it("/insights validates the requested scope and opens Overview", async () => {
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
        expect(name).toBe("insights");
        handler = command.handler;
      },
    } as unknown as ExtensionAPI,
    async (_ctx, tab, scope) => {
      calls.push([tab, scope]);
    },
  );
  if (!handler) expect.fail("Missing handler");
  await handler("90d", ctx);
  expect(notices[0]!).toMatch(/Usage/);
  await handler("30d project", ctx);
  expect(calls).toStrictEqual([["Overview", { days: 30, projectOnly: true }]]);
});
