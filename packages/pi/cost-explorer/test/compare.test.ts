import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type RegisteredCommand,
  type SessionEntry,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { analyze, tokenCount } from "../src/analysis.ts";
import costExplorer from "../src/index.ts";
import { buildComparisonSpec, summarizeComparisonSession } from "../src/session-compare.ts";
import { sampleSession } from "./fixtures.ts";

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
  const events = createEventBus();
  const commands = new Map<string, RegisteredCommand>();
  const notifications: string[] = [];
  const selections: string[][] = [];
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
      select: async (_title: string, options: string[]) => {
        selections.push(options);
        return options[picks.shift() ?? 0];
      },
    },
  } as unknown as ExtensionCommandContext;
  const shutdown = new Set<() => void>();
  costExplorer({
    events,
    on(name: string, handler: () => void) {
      assert.equal(name, "session_shutdown");
      shutdown.add(handler);
      return () => shutdown.delete(handler);
    },
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
  } as unknown as ExtensionAPI);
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
    events,
    add,
    list,
    getEntries,
    shutdown,
    notifications,
    selections,
    picks,
    directory,
    run: () => command.handler("", ctx),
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

test("/compare defaults to memory, reads only the selected history and sends only aggregates to Charts", async (t) => {
  const host = await fakePi(t);
  host.add("live");
  host.add("different-project").cwd = join(host.directory, "other");
  const selected = host.add("private-id");
  const text = await save(selected, sampleSession(4, 1).entries);
  host.add("not-read");
  assert.equal(host.list.mock.callCount(), 0);
  const show = t.mock.fn(
    async (_ctx: ExtensionCommandContext, _spec: ReturnType<typeof buildComparisonSpec>) => true,
  );
  host.events.on("luxass:charts:v1", (receive) => {
    assert.equal(typeof receive, "function");
    (receive as (api: unknown) => void)({ show });
  });
  await host.run();
  assert.deepEqual(host.list.mock.calls[0]?.arguments.slice(0, 2), [host.ctx.cwd, host.directory]);
  assert.equal(host.shutdown.size, 0);
  const [first, second] = host.selections;
  assert.ok(first && second);
  assert.equal(first.length, 3);
  assert.match(first[0]!, /^Current/);
  assert.deepEqual(second, first.slice(1));
  assert.match(second[0]!, /^Saved 1 .*Private name$/);
  assert.equal(host.getEntries.mock.callCount(), 1);
  assert.deepEqual(host.notifications, []);
  assert.equal(show.mock.callCount(), 1);
  const [ctx, spec] = show.mock.calls[0]!.arguments;
  assert.equal(ctx, host.ctx);
  assert.match(spec.title, /Current vs Saved 1 .*not a benchmark/);
  assert.deepEqual(
    spec.panels.map((panel) => panel.yAxis.format),
    ["currency", "compact", "integer", "integer"],
  );
  assert.deepEqual(spec.panels[2]?.marks[0]?.y, [2, 4]);
  assert.deepEqual(spec.panels[3]?.marks[0]?.y, [1, 0]);
  assert.doesNotMatch(
    JSON.stringify(spec),
    /private|jsonl|Prompt|Working on|claude|bash|review|scout/i,
  );
  assert.equal(await readFile(selected.path, "utf8"), text);
});

test("two saved sessions keep picker order and fall back without a viewer, on unsupported images or on failure", async (t) => {
  const host = await fakePi(t);
  await save(host.add("one"), sampleSession(1, 1).entries);
  await save(host.add("two"), sampleSession(2, 1).entries);
  const compareSaved = async () => {
    host.picks.push(2, 1);
    await host.run();
  };
  await compareSaved();
  const text = host.notifications[0]!;
  assert.match(text, /Session history +Saved 2 +Saved 1/);
  assert.match(text, /Model requests +2 +1/);
  assert.match(text, /Request time \(sum\) +n\/a +n\/a/);
  assert.doesNotMatch(text, /private|jsonl/i);
  let viewer: unknown = { render() {} };
  host.events.on("luxass:charts:v1", (receive) => (receive as (api: unknown) => void)(viewer));
  await compareSaved();
  viewer = { show: async () => false };
  await compareSaved();
  viewer = {
    show: async () => {
      throw new Error("Private viewer error");
    },
  };
  await compareSaved();
  assert.deepEqual(host.notifications, [text, text, text, text]);
  assert.equal(host.getEntries.mock.callCount(), 0);
});

test("/compare skips listing without UI and stops before analysis on empty lists or cancellation", async (t) => {
  const host = await fakePi(t);
  host.ctx.hasUI = false;
  await host.run();
  assert.equal(host.list.mock.callCount(), 0);
  host.ctx.hasUI = true;
  await host.run();
  assert.match(host.notifications[0]!, /No other saved sessions/);
  host.add("unreadable");
  host.picks.push(-1, 0, -1);
  await host.run();
  await host.run();
  assert.equal(host.selections.length, 3);
  assert.equal(host.getEntries.mock.callCount(), 0);
  assert.equal(host.notifications.length, 1);
});

test("shutdown or session changes during discovery never open a stale picker", async (t) => {
  const host = await fakePi(t);
  host.add("saved");
  const pending = host.run();
  for (const close of host.shutdown) close();
  await pending;
  const replaced = host.run();
  host.ctx.sessionManager.getSessionId = () => "replacement";
  await replaced;
  assert.equal(host.shutdown.size, 0);
  assert.deepEqual(host.selections, []);
  assert.deepEqual(host.notifications, []);
});

test("missing, replaced and truncated files fail without exposing paths or partial totals", async (t) => {
  const host = await fakePi(t);
  const session = host.add("private-id");
  await host.run();
  await save({ ...session, id: "changed" }, []);
  await host.run();
  const text = await save(session, sampleSession(1, 1).entries);
  await writeFile(session.path, `${text}\n{"type":`);
  await host.run();
  assert.equal(host.notifications.length, 3);
  for (const notification of host.notifications) {
    assert.match(notification, /Could not read/);
    assert.doesNotMatch(notification, /private|jsonl|Recorded cost/i);
  }
});
