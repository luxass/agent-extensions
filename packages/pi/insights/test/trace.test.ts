import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { sampleSession } from "../../cost-explorer/test/fixtures.ts";
import { buildTraceSpec, readTrace } from "../src/trace-data.ts";
import { registerTrace, traceTab } from "../src/trace.ts";

const usage = {
  input: 40,
  cacheRead: 50,
  cacheWrite: 10,
  output: 20,
  totalTokens: 120,
  cost: { input: 0.1, output: 0.2, cacheRead: 0.1, cacheWrite: 0.1, total: 0.5 },
};

function reply(id: string, values = usage) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-03-01T11:00:00Z",
    message: {
      role: "assistant",
      api: "anthropic-messages",
      provider: "test",
      model: "private-model",
      content: [{ type: "text", text: "private reply" }],
      timestamp: 100,
      usage: values,
      stopReason: "stop",
    },
  } satisfies SessionEntry;
}

const compaction = {
  type: "compaction",
  id: "compact",
  parentId: "first",
  firstKeptEntryId: "first",
  timestamp: "2026-03-01T11:01:00Z",
  summary: "private summary",
  tokensBefore: 80_000,
  usage: { ...usage, cost: { ...usage.cost, total: 99 } },
} satisfies SessionEntry;

const branch = [
  reply("first"),
  compaction,
  { ...reply("last", { ...usage, cacheRead: 0 }), parentId: compaction.id },
];

test("trace follows parent order, not timestamps, and marks compaction between requests", () => {
  const spec = buildTraceSpec(readTrace(branch));
  assert.ok(spec);
  assert.deepEqual(
    spec.metrics.map((metric) => metric.value),
    [2, 1, 0.5],
  );
  assert.deepEqual(
    spec.panels.map((panel) => panel.yAxis.format),
    ["compact", "percent", "currency", "compact"],
  );
  const series = spec.panels.map((panel) => {
    assert.deepEqual(panel.x, [1, 2]);
    const [line, rule] = panel.marks;
    assert.ok(line?.type === "line");
    assert.ok(rule?.type === "rule");
    assert.equal(rule.x, 1.5);
    return line.y;
  });
  assert.deepEqual(series, [
    [100, 50],
    [0.5, 0],
    [0.5, 0.5],
    [20, 20],
  ]);
  assert.doesNotMatch(JSON.stringify(spec), /private|first|last/);
});

test("the peak metric fits a dashboard without changing recorded request costs", () => {
  const total = 0.123456789123456;
  const trace = readTrace([reply("usage", { ...usage, cost: { ...usage.cost, total } })]);
  const spec = buildTraceSpec(trace);
  assert.equal(spec?.metrics.at(-1)?.value, 0.123457);
  const mark = spec?.panels.find((panel) => panel.yAxis.format === "currency")?.marks[0];
  assert.ok(mark?.type === "line");
  assert.deepEqual(mark.y, [total]);
});

test("only assistant usage contributes, never tool, agent, or background records", () => {
  const { entries, branchIds } = sampleSession(8, 3);
  const trace = readTrace(entries.filter((entry) => branchIds.has(entry.id)));
  assert.equal(trace.requests.length, 21);
  assert.equal(trace.events.length, 22);
  assert.doesNotMatch(
    JSON.stringify(buildTraceSpec(trace)),
    /Prompt 5|Working on it|done|bash|review|scout/,
  );
});

test("absent observations leave gaps, not zeros or an empty chart", () => {
  const empty = reply("empty", {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  assert.equal(buildTraceSpec(readTrace([])), undefined);
  assert.equal(buildTraceSpec(readTrace([empty, compaction])), undefined);
  const spec = buildTraceSpec(readTrace([empty, reply("priced"), compaction]));
  assert.ok(spec);
  for (const { marks } of spec.panels) {
    assert.ok(marks[0]?.type === "line");
    assert.equal(marks[0].y[0], null);
    assert.ok(marks[1]?.type === "rule");
    assert.equal(marks[1].x, 2.5);
  }
});

test("a long trace preserves actual spikes and cache drops within the dashboard limits", () => {
  const entries: SessionEntry[] = [];
  for (let n = 1; n <= 4000; n++) {
    entries.push(
      reply(String(n), {
        ...usage,
        cacheRead: n === 25 ? 0 : 50,
        cost: { ...usage.cost, total: n === 15 ? 12 : 0.5 },
      }),
    );
    if (n % 10 === 0) entries.push(compaction);
  }
  const spec = buildTraceSpec(readTrace(entries));
  assert.ok(spec);
  assert.match(spec.subtitle, /sampled.*last 12/);
  assert.deepEqual(
    spec.metrics.map((metric) => metric.value),
    [4000, 400, 12],
  );
  for (const { x, marks, yAxis } of spec.panels) {
    assert.ok(x.length <= 240);
    assert.equal(x[0], 1);
    assert.equal(x.at(-1), 4000);
    assert.ok(marks.length <= 32);
    for (const rule of marks.slice(1)) {
      assert.ok(rule.type === "rule");
      assert.ok(x.includes(rule.x - 0.5));
      if (rule.x < 4000) assert.ok(x.includes(rule.x + 0.5));
    }
    assert.ok(marks[0]?.type === "line");
    assert.equal(marks[0].y.length, x.length);
    if (yAxis.format === "currency") assert.equal(marks[0].y[x.indexOf(15)], 12);
    if (yAxis.format === "percent") assert.equal(marks[0].y[x.indexOf(25)], 0);
  }
});

function fakePi(entries: SessionEntry[] = branch, mode = "tui") {
  const commands = new Map<string, RegisteredCommand>();
  const state = {
    opened: [] as string[],
    reads: 0,
    notices: [] as string[],
    choices: [] as (number | string)[],
    dialogs: [] as { title: string; options: string[] }[],
    confirmations: [] as string[],
    confirm: false,
    idle: true,
    leaf: entries.at(-1)?.id,
    moves: [] as unknown[],
  };
  registerTrace(
    {
      registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    } as unknown as ExtensionAPI,
    async (context, tab) => {
      assert.equal(context, ctx);
      state.opened.push(tab);
    },
  );
  const command = commands.get("trace");
  assert.ok(command);
  const ctx = {
    mode,
    sessionManager: {
      getBranch() {
        state.reads++;
        return entries;
      },
      getLeafId: () => state.leaf,
    },
    ui: {
      notify: (message: string) => state.notices.push(message),
      select(title: string, options: string[]) {
        state.dialogs.push({ title, options });
        const choice = state.choices.shift();
        if (typeof choice === "string") assert.ok(options.includes(choice));
        return typeof choice === "number" ? options[choice] : choice;
      },
      confirm(title: string, message: string) {
        state.confirmations.push(`${title}\n${message}`);
        return state.confirm;
      },
    },
    isIdle: () => state.idle,
    navigateTree(...args: unknown[]) {
      state.moves.push(args);
      return { cancelled: false };
    },
  } as unknown as ExtensionCommandContext;
  return { state, ctx, run: (args = "") => command.handler(args, ctx) };
}

test("/trace opens Trace and shares one snapshot across rows, chart and picker", async () => {
  const { state, ctx, run } = fakePi();
  await run();
  const tab = traceTab(ctx);
  assert.equal(tab.label, "Trace");
  assert.deepEqual(state.opened, [tab.label]);
  assert.equal(state.reads, 0);
  const page = await tab.load(new AbortController().signal);
  assert.deepEqual(page.metrics, [
    ["Requests", "2"],
    ["Compactions", "1"],
    ["Peak request cost", "#1 · $0.500"],
  ]);
  const rows = page.sections[0]!.rows;
  assert.equal(rows[0]!.amount, 100);
  assert.match(rows[0]!.detail!, /50% cached/);
  assert.equal(rows[0]!.value, "$0.500");
  assert.match(rows[1]!.label, /Compaction after #1/);
  assert.equal(rows[1]!.value, "~80k tokens before");
  assert.match(rows[2]!.label, /#2/);
  assert.deepEqual(page.chart, buildTraceSpec(readTrace(branch)));
  assert.doesNotMatch(JSON.stringify(page), /private/);
  assert.ok(page.action);
  assert.equal(await page.action.run(), undefined);
  assert.match(state.dialogs[0]!.title, /events 1–3/);
  assert.equal(state.reads, 1);
  assert.deepEqual(state.notices, []);
});

test("Trace can browse without a chart and closes after a successful move", async () => {
  const { ctx, state } = fakePi([compaction, { ...compaction, id: "second" }]);
  const page = await traceTab(ctx).load(new AbortController().signal);
  assert.equal(page.chart, undefined);
  assert.ok(page.action);
  state.confirm = true;
  state.choices.push(0, "Move session here…");
  assert.equal(await page.action.run(), "close");
  assert.deepEqual(state.moves, [["compact", { summarize: false }]]);
});

test("an empty Trace tab has no chart or picker", async () => {
  const { ctx } = fakePi([]);
  const page = await traceTab(ctx).load(new AbortController().signal);
  assert.match(page.warning!, /No assistant requests/);
  assert.equal(page.chart, undefined);
  assert.equal(page.action, undefined);
});

test("non-TUI trace commands report the branch summary without opening the dashboard", async () => {
  const { state, run } = fakePi(branch, "print");
  await run();
  await run("events 1");
  assert.deepEqual(state.opened, []);
  assert.equal(state.notices.length, 2);
  for (const message of state.notices) {
    assert.match(message, /2 requests · 1 compaction/);
    assert.match(message, /100 prompt · 50% cached · \$0.500/);
    assert.match(message, /\/trace events/);
  }
  const empty = fakePi([], "print");
  await empty.run();
  assert.match(empty.state.notices[0]!, /No assistant requests/);
});

test("events step through the same snapshot and never navigate just by opening details", async () => {
  const { state, run } = fakePi();
  state.choices.push(0, "Next event", "Previous event", "Move session here…");
  await run("events");
  assert.equal(state.reads, 1);
  assert.match(state.dialogs[1]!.title, /Entry first/);
  assert.match(state.dialogs[2]!.title, /Compaction after #1/);
  assert.match(state.dialogs[2]!.title, /Previous request #1 · prompt 100/);
  assert.match(state.dialogs[2]!.title, /Next request #2 · prompt 50/);
  assert.match(state.confirmations[0]!, /Later entries stay in \/tree/);
  assert.deepEqual(state.moves, []);
});

test("events page back and distinguish two compactions at the same boundary", async () => {
  const entries = [
    compaction,
    { ...compaction, id: "second" },
    ...Array.from({ length: 8 }, (_, i) => reply(String(i))),
  ];
  const { state, run } = fakePi(entries);
  state.choices.push("Older events", 1, "Next event", "Back to events");
  await run("events");
  assert.match(state.dialogs[2]!.title, /Entry second/);
  assert.match(state.dialogs[3]!.title, /Entry 0/);
  assert.match(state.dialogs[4]!.title, /events 3–10/);
  assert.equal(state.reads, 1);
  assert.equal(buildTraceSpec(readTrace(entries))?.panels[0]?.marks.length, 2);
});

test("the picker never offers to move to a tool call or the current leaf", async () => {
  const call = reply("tool-call");
  const { state, run } = fakePi([
    { ...call, message: { ...call.message, stopReason: "toolUse" } },
    {
      ...call,
      id: "stop-with-call",
      message: {
        ...call.message,
        content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
      },
    },
    reply("leaf"),
  ]);
  state.choices.push("Next event", "Next event");
  await run("events 1");
  for (const dialog of state.dialogs) assert.ok(!dialog.options.includes("Move session here…"));
  assert.deepEqual(state.moves, []);
});

test("a move requires explicit confirmation, an idle Pi and an unchanged branch", async () => {
  const { state, run } = fakePi();
  state.confirm = true;
  state.idle = false;
  state.choices.push("Move session here…");
  await run("events 1");
  state.idle = true;
  state.leaf = "changed";
  state.choices.push("Move session here…");
  await run("events 1");
  assert.deepEqual(state.moves, []);
  state.leaf = "last";
  state.choices.push("Next event", "Move session here…");
  await run("events 1");
  assert.deepEqual(state.moves, [["compact", { summarize: false }]]);
});
