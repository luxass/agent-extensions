import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type RegisteredCommand,
  type SessionEntry,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { analyze, tokenCount } from "../../cost-explorer/src/analysis.ts";
import { sampleSession } from "../../cost-explorer/test/fixtures.ts";
import {
  buildComparisonSpec,
  compareTab,
  registerCompare,
  summarizeComparisonSession,
} from "../src/session-compare.ts";

test("comparison includes all branches and usage sources but counts only assistant requests", () => {
  const { entries, branchIds } = sampleSession();
  const analysis = analyze(entries, branchIds);
  const summary = summarizeComparisonSession(entries, 0);
  assert.ok(analysis.offBranchCost > 0);
  assert.deepEqual(summary.total, analysis.total);
  assert.equal(summary.requests, 36);
  assert.ok(analysis.total.count > summary.requests);
  assert.equal(summary.failed, analysis.failedCount);
  assert.equal(summary.unpriced, 6);
  assert.equal(summary.attempts, 36);
  assert.equal(summary.results, 36);
  assert.equal(
    summary.errors,
    entries.filter(
      (entry) =>
        entry.type === "message" && entry.message.role === "toolResult" && entry.message.isError,
    ).length,
  );
});

test("span includes gaps; only complete sets of measured durations appear in the dashboard", () => {
  const { entries } = sampleSession(1, 2);
  const first = entries[1];
  const last = entries.at(-1);
  assert.ok(first?.type === "message" && first.message.role === "assistant");
  assert.ok(last?.type === "message" && last.message.role === "assistant");
  first.message.durationMs = 0;
  const partial = summarizeComparisonSession(entries.slice(0, 2), 1);
  assert.equal(partial.requestMs, 0);
  assert.equal(partial.toolMs, undefined);
  assert.equal(partial.attempts, 1);
  assert.equal(partial.results, 0);
  assert.equal(partial.errors, 0);
  assert.equal(summarizeComparisonSession(entries, 1).requestMs, undefined);
  last.message.durationMs = 1250;
  const complete = summarizeComparisonSession(entries, 0);
  assert.equal(complete.spanMs, 123_000);
  assert.equal(complete.toolMs, 620);
  const spec = buildComparisonSpec(complete, partial);
  assert.deepEqual(spec.metrics, [
    { label: "Current · span", value: 123, format: "duration" },
    { label: "Current · request sum", value: 1.25, format: "duration" },
    { label: "Current · tool sum", value: 0.62, format: "duration" },
    { label: "Saved 1 · span", value: 41, format: "duration" },
    { label: "Saved 1 · request sum", value: 0, format: "duration" },
  ]);
  last.timestamp = "invalid";
  last.message.durationMs = -1;
  const invalid = summarizeComparisonSession(entries, 1);
  assert.equal(invalid.spanMs, undefined);
  assert.equal(invalid.requestMs, undefined);
});

test("missing usage is not a zero bar and unpriced records stay visible", () => {
  const empty = summarizeComparisonSession([], 0);
  const saved = summarizeComparisonSession(sampleSession(3, 1).entries, 1);
  const spec = buildComparisonSpec(empty, saved);
  assert.equal(spec.metrics?.length, 1);
  assert.match(spec.subtitle, /Current: no usage/);
  assert.match(spec.subtitle, /Saved 1: 1 with tokens but \$0/);
  assert.ok(saved.total);
  assert.deepEqual(spec.panels[0]?.marks[0]?.y, [saved.total.cost.total]);
  const bars = spec.panels[1]!.marks;
  assert.deepEqual(
    bars.map((bar) => bar.y),
    [[saved.total.input], [saved.total.output], [saved.total.cacheRead], [saved.total.cacheWrite]],
  );
  assert.equal(
    bars.reduce((sum, bar) => sum + bar.y[0]!, 0),
    tokenCount(saved.total),
  );
  assert.equal(buildComparisonSpec(empty, summarizeComparisonSession([], 1)).metrics, undefined);
});

async function fakePi(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "pi-compare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "private-project");
  const sessions: SessionInfo[] = [];
  const list = t.mock.method(SessionManager, "list", async () => sessions);
  const controller = new AbortController();
  const open = t.mock.fn(async (_ctx: ExtensionCommandContext, _tab: string) => {});
  const commands = new Map<string, RegisteredCommand>();
  const notifications: string[] = [];
  const selections: string[][] = [];
  const signals: AbortSignal[] = [];
  const picks: number[] = [];
  const getEntries = t.mock.fn(() => sampleSession(1, 2).entries);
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
  assert.ok(command);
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

test("/compare opens the Compare tab without listing sessions and skips non-UI contexts", async (t) => {
  const host = await fakePi(t);
  assert.equal(host.tab.label, "Compare");
  await host.run();
  assert.deepEqual(host.open.mock.calls[0]?.arguments, [host.ctx, host.tab.label]);
  host.ctx.hasUI = false;
  await host.run();
  assert.equal(host.open.mock.callCount(), 1);
  assert.equal(host.list.mock.callCount(), 0);
});

test("Compare defaults to memory, reads only the selected history and returns only aggregates", async (t) => {
  const host = await fakePi(t);
  host.add("live");
  host.add("different-project").cwd = join(host.directory, "other");
  const selected = host.add("private-id");
  const text = await save(selected, sampleSession(4, 1).entries);
  host.add("not-read");
  assert.equal(host.list.mock.callCount(), 0);
  const page = await host.load();
  assert.deepEqual(host.list.mock.calls[0]?.arguments.slice(0, 2), [host.ctx.cwd, host.directory]);
  assert.deepEqual(host.signals, [host.controller.signal, host.controller.signal]);
  const [first, second] = host.selections;
  assert.ok(first && second);
  assert.equal(first.length, 3);
  assert.match(first[0]!, /^Current/);
  assert.deepEqual(second, first.slice(1));
  assert.match(second[0]!, /^Saved 1 .*Private name$/);
  assert.equal(host.getEntries.mock.callCount(), 1);
  assert.deepEqual(host.notifications, []);
  assert.deepEqual(page.sections[0]?.columns, ["Current", "Saved 1"]);
  assert.equal(await page.action?.run(), "refresh");
  const spec = page.chart as ReturnType<typeof buildComparisonSpec>;
  assert.match(spec.title, /Current vs Saved 1 .*not a benchmark/);
  assert.deepEqual(
    spec.panels.map((panel) => panel.yAxis.format),
    ["currency", "compact", "integer", "integer"],
  );
  assert.deepEqual(spec.panels[2]?.marks[0]?.y, [2, 4]);
  assert.deepEqual(spec.panels[3]?.marks[0]?.y, [1, 0]);
  assert.doesNotMatch(
    JSON.stringify(page),
    /private|jsonl|Prompt|Working on|claude|bash|review|scout/i,
  );
  assert.equal(await readFile(selected.path, "utf8"), text);
});

test("two saved sessions keep picker order in native columns without a chart viewer", async (t) => {
  const host = await fakePi(t);
  await save(host.add("one"), sampleSession(1, 1).entries);
  await save(host.add("two"), sampleSession(2, 1).entries);
  host.picks.push(2, 1);
  const page = await host.load();
  const section = page.sections[0];
  assert.ok(section);
  assert.equal(section.title, "Session history");
  assert.deepEqual(section.columns, ["Saved 2", "Saved 1"]);
  assert.equal(section.rows.length, 15);
  assert.deepEqual(
    section.rows.find((row) => row.label === "Model requests"),
    {
      label: "Model requests",
      detail: "2",
      value: "1",
    },
  );
  assert.deepEqual(
    section.rows.find((row) => row.label === "Request time (sum)"),
    {
      label: "Request time (sum)",
      detail: "n/a",
      value: "n/a",
    },
  );
  assert.doesNotMatch(JSON.stringify(page), /private|jsonl/i);
  assert.deepEqual(host.notifications, []);
  assert.equal(host.getEntries.mock.callCount(), 0);
});

test("empty lists and either cancelled picker offer reselection without analysis", async (t) => {
  const host = await fakePi(t);
  const empty = await host.load();
  assert.match(empty.subtitle, /No other saved sessions/);
  host.add("unreadable");
  host.picks.push(-1, 0, -1);
  for (const page of [empty, await host.load(), await host.load()]) {
    assert.deepEqual(page.sections, []);
    assert.equal(page.chart, undefined);
    assert.equal(page.warning, undefined);
    assert.equal(await page.action?.run(), "refresh");
  }
  assert.equal(host.selections.length, 3);
  assert.equal(host.getEntries.mock.callCount(), 0);
  assert.deepEqual(host.notifications, []);
});

test("shutdown or session changes during discovery never open a stale picker", async (t) => {
  const host = await fakePi(t);
  host.add("saved");
  const pending = host.load();
  host.controller.abort();
  assert.equal((await pending).chart, undefined);
  const replaced = host.tab.load(new AbortController().signal);
  host.ctx.sessionManager.getSessionId = () => "replacement";
  await replaced;
  assert.deepEqual(host.selections, []);
  assert.deepEqual(host.notifications, []);
});

test("aborting the first picker prevents the second picker and any analysis", async (t) => {
  const host = await fakePi(t);
  host.add("saved");
  const select = host.ctx.ui.select.bind(host.ctx.ui);
  host.ctx.ui.select = async (...args) => {
    const result = await select(...args);
    host.controller.abort();
    return result;
  };
  const page = await host.load();
  assert.equal(host.selections.length, 1);
  assert.equal(host.getEntries.mock.callCount(), 0);
  assert.equal(page.chart, undefined);
  assert.equal(page.warning, undefined);
  assert.deepEqual(host.notifications, []);
});

test("missing, replaced and truncated files fail without exposing paths or partial totals", async (t) => {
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
  assert.deepEqual(host.notifications, []);
  for (const page of pages) {
    assert.match(page.warning!, /Could not read/);
    assert.doesNotMatch(JSON.stringify(page), /private|jsonl|Recorded cost/i);
    assert.equal(page.chart, undefined);
    assert.deepEqual(page.sections, []);
    assert.equal(await page.action?.run(), "refresh");
  }
});
