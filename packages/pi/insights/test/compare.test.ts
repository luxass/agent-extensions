import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type RegisteredCommand,
  type SessionEntry,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi, type TestContext } from "vitest";

import { analyze, tokenCount } from "../../cost-explorer/src/analysis.ts";
import { sampleSession } from "../../cost-explorer/test/fixtures.ts";
import {
  buildComparisonSpec,
  compareTab,
  registerCompare,
  summarizeComparisonSession,
} from "../src/session-compare.ts";

it("comparison includes all branches and usage sources but counts only assistant requests", () => {
  const { entries, branchIds } = sampleSession();
  const analysis = analyze(entries, branchIds);
  const summary = summarizeComparisonSession(entries, 0);
  expect(analysis.offBranchCost).toBeGreaterThan(0);
  expect(summary.total).toStrictEqual(analysis.total);
  expect(summary.requests).toBe(36);
  expect(analysis.total.count).toBeGreaterThan(summary.requests);
  expect(summary.failed).toBe(analysis.failedCount);
  expect(summary.unpriced).toBe(6);
  expect(summary.attempts).toBe(36);
  expect(summary.results).toBe(36);
  expect(summary.errors).toBe(
    entries.filter(
      (entry) =>
        entry.type === "message" && entry.message.role === "toolResult" && entry.message.isError,
    ).length,
  );
});

it("span includes gaps; only complete sets of measured durations appear in the dashboard", () => {
  const { entries } = sampleSession(1, 2);
  const first = entries[1];
  const last = entries.at(-1);
  if (first?.type !== "message" || first.message.role !== "assistant")
    expect.fail("Expected an assistant message");
  if (last?.type !== "message" || last.message.role !== "assistant")
    expect.fail("Expected an assistant message");
  first.message.durationMs = 0;
  const partial = summarizeComparisonSession(entries.slice(0, 2), 1);
  expect(partial.requestMs).toBe(0);
  expect(partial.toolMs).toBeUndefined();
  expect(partial.attempts).toBe(1);
  expect(partial.results).toBe(0);
  expect(partial.errors).toBe(0);
  expect(summarizeComparisonSession(entries, 1).requestMs).toBeUndefined();
  last.message.durationMs = 1250;
  const complete = summarizeComparisonSession(entries, 0);
  expect(complete.spanMs).toBe(123_000);
  expect(complete.toolMs).toBe(620);
  const spec = buildComparisonSpec(complete, partial);
  expect(spec.metrics).toStrictEqual([
    { label: "Current · span", value: 123, format: "duration" },
    { label: "Current · request sum", value: 1.25, format: "duration" },
    { label: "Current · tool sum", value: 0.62, format: "duration" },
    { label: "Saved 1 · span", value: 41, format: "duration" },
    { label: "Saved 1 · request sum", value: 0, format: "duration" },
  ]);
  last.timestamp = "invalid";
  last.message.durationMs = -1;
  const invalid = summarizeComparisonSession(entries, 1);
  expect(invalid.spanMs).toBeUndefined();
  expect(invalid.requestMs).toBeUndefined();
});

it("missing usage is not a zero bar and unpriced records stay visible", () => {
  const empty = summarizeComparisonSession([], 0);
  const saved = summarizeComparisonSession(sampleSession(3, 1).entries, 1);
  const spec = buildComparisonSpec(empty, saved);
  expect(spec.metrics?.length).toBe(1);
  expect(spec.subtitle).toMatch(/Current: no usage/);
  expect(spec.subtitle).toMatch(/Saved 1: 1 with tokens but \$0/);
  if (!saved.total) expect.fail("Missing saved.total");
  expect(spec.panels[0]?.marks[0]?.y).toStrictEqual([saved.total.cost.total]);
  const bars = spec.panels[1]!.marks;
  expect(bars.map((bar) => bar.y)).toStrictEqual([
    [saved.total.input],
    [saved.total.output],
    [saved.total.cacheRead],
    [saved.total.cacheWrite],
  ]);
  expect(bars.reduce((sum, bar) => sum + bar.y[0]!, 0)).toBe(tokenCount(saved.total));
  expect(buildComparisonSpec(empty, summarizeComparisonSession([], 1)).metrics).toBeUndefined();
});

async function fakePi(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "pi-compare-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "private-project");
  const sessions: SessionInfo[] = [];
  const list = vi.spyOn(SessionManager, "list").mockImplementation(async () => sessions);
  t.onTestFinished(() => {
    list.mockRestore();
  });
  const controller = new AbortController();
  const open = vi.fn(async (_ctx: ExtensionCommandContext, _tab: string) => {});
  const commands = new Map<string, RegisteredCommand>();
  const notifications: string[] = [];
  const selections: string[][] = [];
  const signals: AbortSignal[] = [];
  const picks: number[] = [];
  const getEntries = vi.fn(() => sampleSession(1, 2).entries);
  const ctx = {
    hasUI: true,
    mode: "tui",
    cwd,
    sessionManager: {
      getSessionDir: () => directory,
      getSessionId: () => "live",
      getSessionFile: () => join(directory, "live.jsonl"),
      getEntries,
    },
    ui: {
      notify: (text: string) => notifications.push(text),
      select: async (_title: string, options: string[], dialog: { signal: AbortSignal }) => {
        signals.push(dialog.signal);
        selections.push(options);
        return options[picks.shift() ?? 0];
      },
    },
  } as unknown as ExtensionCommandContext;
  const tab = compareTab(ctx);
  registerCompare(
    {
      registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    } as unknown as ExtensionAPI,
    open,
  );
  const command = commands.get("compare");
  if (!command) expect.fail("Missing command");
  function add(id: string) {
    const session = {
      id,
      path: join(directory, `${id}.jsonl`),
      cwd,
      name: "\u001b[31mPrivate\nname",
      created: new Date(0),
      modified: new Date(0),
      messageCount: 1,
      firstMessage: "Private prompt",
      allMessagesText: "Private content",
    };
    sessions.push(session);
    return session;
  }
  return {
    ctx,
    tab,
    open,
    add,
    list,
    getEntries,
    controller,
    signals,
    notifications,
    selections,
    picks,
    directory,
    run: () => command.handler("", ctx),
    load: () => tab.load(controller.signal),
  };
}

async function save(session: SessionInfo, entries: SessionEntry[]) {
  const header = {
    type: "session",
    id: session.id,
    cwd: session.cwd,
    version: 3,
    timestamp: session.created,
  };
  const text = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n");
  await writeFile(session.path, text);
  return text;
}

it("/compare opens the Compare tab without listing sessions and skips non-UI contexts", async (t) => {
  const host = await fakePi(t);
  expect(host.tab.label).toBe("Compare");
  await host.run();
  expect(host.open.mock.calls[0]).toStrictEqual([host.ctx, host.tab.label]);
  host.ctx.hasUI = false;
  await host.run();
  expect(host.open).toHaveBeenCalledTimes(1);
  expect(host.list).toHaveBeenCalledTimes(0);
});

it("Compare defaults to memory, reads only the selected history and returns only aggregates", async (t) => {
  const host = await fakePi(t);
  host.add("live");
  host.add("different-project").cwd = join(host.directory, "other");
  const selected = host.add("private-id");
  const text = await save(selected, sampleSession(4, 1).entries);
  host.add("not-read");
  expect(host.list).toHaveBeenCalledTimes(0);
  const page = await host.load();
  expect(host.list.mock.calls[0]?.slice(0, 2)).toStrictEqual([host.ctx.cwd, host.directory]);
  expect(host.signals).toStrictEqual([host.controller.signal, host.controller.signal]);
  const [first, second] = host.selections;
  if (!first || !second) expect.fail("Expected two session selections");
  expect(first).toHaveLength(3);
  expect(first[0]!).toMatch(/^Current/);
  expect(second).toStrictEqual(first.slice(1));
  expect(second[0]!).toMatch(/^Saved 1 .*Private name$/);
  expect(host.getEntries).toHaveBeenCalledTimes(1);
  expect(host.notifications).toStrictEqual([]);
  expect(page.sections[0]?.columns).toStrictEqual(["Current", "Saved 1"]);
  expect(await page.action?.run()).toBe("refresh");
  const spec = page.chart as ReturnType<typeof buildComparisonSpec>;
  expect(spec.title).toMatch(/Current vs Saved 1 .*not a benchmark/);
  expect(spec.panels.map((panel) => panel.yAxis.format)).toStrictEqual([
    "currency",
    "compact",
    "integer",
    "integer",
  ]);
  expect(spec.panels[2]?.marks[0]?.y).toStrictEqual([2, 4]);
  expect(spec.panels[3]?.marks[0]?.y).toStrictEqual([1, 0]);
  expect(JSON.stringify(page)).not.toMatch(
    /private|jsonl|Prompt|Working on|claude|bash|review|scout/i,
  );
  expect(await readFile(selected.path, "utf8")).toBe(text);
});

it("two saved sessions keep picker order in native columns without a chart viewer", async (t) => {
  const host = await fakePi(t);
  await save(host.add("one"), sampleSession(1, 1).entries);
  await save(host.add("two"), sampleSession(2, 1).entries);
  host.picks.push(2, 1);
  const page = await host.load();
  const section = page.sections[0];
  if (!section) expect.fail("Missing section");
  expect(section.title).toBe("Session history");
  expect(section.columns).toStrictEqual(["Saved 2", "Saved 1"]);
  expect(section.rows).toHaveLength(15);
  expect(section.rows.find((row) => row.label === "Model requests")).toStrictEqual({
    label: "Model requests",
    detail: "2",
    value: "1",
  });
  expect(section.rows.find((row) => row.label === "Request time (sum)")).toStrictEqual({
    label: "Request time (sum)",
    detail: "n/a",
    value: "n/a",
  });
  expect(JSON.stringify(page)).not.toMatch(/private|jsonl/i);
  expect(host.notifications).toStrictEqual([]);
  expect(host.getEntries).toHaveBeenCalledTimes(0);
});

it("empty lists and either cancelled picker offer reselection without analysis", async (t) => {
  const host = await fakePi(t);
  const empty = await host.load();
  expect(empty.subtitle).toMatch(/No other saved sessions/);
  host.add("unreadable");
  host.picks.push(-1, 0, -1);
  for (const page of [empty, await host.load(), await host.load()]) {
    expect(page.sections).toStrictEqual([]);
    expect(page.chart).toBeUndefined();
    expect(page.warning).toBeUndefined();
    expect(await page.action?.run()).toBe("refresh");
  }
  expect(host.selections).toHaveLength(3);
  expect(host.getEntries).toHaveBeenCalledTimes(0);
  expect(host.notifications).toStrictEqual([]);
});

it("shutdown or session changes during discovery never open a stale picker", async (t) => {
  const host = await fakePi(t);
  host.add("saved");
  const pending = host.load();
  host.controller.abort();
  expect((await pending).chart).toBeUndefined();
  const replaced = host.tab.load(new AbortController().signal);
  host.ctx.sessionManager.getSessionId = () => "replacement";
  await replaced;
  expect(host.selections).toStrictEqual([]);
  expect(host.notifications).toStrictEqual([]);
});

it("aborting the first picker prevents the second picker and any analysis", async (t) => {
  const host = await fakePi(t);
  host.add("saved");
  const select = host.ctx.ui.select.bind(host.ctx.ui);
  host.ctx.ui.select = async (...args) => {
    const result = await select(...args);
    host.controller.abort();
    return result;
  };
  const page = await host.load();
  expect(host.selections).toHaveLength(1);
  expect(host.getEntries).toHaveBeenCalledTimes(0);
  expect(page.chart).toBeUndefined();
  expect(page.warning).toBeUndefined();
  expect(host.notifications).toStrictEqual([]);
});

it("missing, replaced and truncated files fail without exposing paths or partial totals", async (t) => {
  const host = await fakePi(t);
  const session = host.add("private-id");
  const pages = [await host.load()];
  await save({ ...session, id: "changed" }, []);
  pages.push(await host.load());
  const text = await save(session, sampleSession(1, 1).entries);
  await writeFile(session.path, `${text}\n{"type":`);
  pages.push(await host.load());
  // A complete JSONL prefix still parses and retains the original session header.
  session.messageCount = 8;
  await save(session, sampleSession(1, 1).entries);
  pages.push(await host.load());
  expect(host.notifications).toStrictEqual([]);
  for (const page of pages) {
    expect(page.warning!).toMatch(/Could not read/);
    expect(JSON.stringify(page)).not.toMatch(/private|jsonl|Recorded cost/i);
    expect(page.chart).toBeUndefined();
    expect(page.sections).toStrictEqual([]);
    expect(await page.action?.run()).toBe("refresh");
  }
});
