import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("trace follows parent order, not timestamps, and marks compaction between requests", () => {
  const spec = buildTraceSpec(readTrace(branch));
  if (!spec) expect.fail("Missing spec");
  expect(spec.metrics.map((metric) => metric.value)).toStrictEqual([2, 1, 0.5]);
  expect(spec.panels.map((panel) => panel.yAxis.format)).toStrictEqual([
    "compact",
    "percent",
    "currency",
    "compact",
  ]);
  const series = spec.panels.map((panel) => {
    expect(panel.x).toStrictEqual([1, 2]);
    const [line, rule] = panel.marks;
    if (line?.type !== "line") expect.fail("Expected line content");
    if (rule?.type !== "rule") expect.fail("Expected rule content");
    expect(rule.x).toBe(1.5);
    return line.y;
  });
  expect(series).toStrictEqual([
    [100, 50],
    [0.5, 0],
    [0.5, 0.5],
    [20, 20],
  ]);
  expect(JSON.stringify(spec)).not.toMatch(/private|first|last/);
});

it("only the peak metric rounds the cost, not the plotted request", () => {
  const total = 0.123456789123456;
  const trace = readTrace([reply("usage", { ...usage, cost: { ...usage.cost, total } })]);
  const spec = buildTraceSpec(trace);
  expect(spec?.metrics.at(-1)?.value).toBe(0.123457);
  const mark = spec?.panels.find((panel) => panel.yAxis.format === "currency")?.marks[0];
  if (mark?.type !== "line") expect.fail("Expected line content");
  expect(mark.y).toStrictEqual([total]);
});

it("only assistant usage contributes, never tool, agent, or background records", () => {
  const { entries, branchIds } = sampleSession(8, 3);
  const trace = readTrace(entries.filter((entry) => branchIds.has(entry.id)));
  expect(trace.requests).toHaveLength(21);
  expect(trace.events).toHaveLength(22);
  expect(JSON.stringify(buildTraceSpec(trace))).not.toMatch(
    /Prompt 5|Working on it|done|bash|review|scout/,
  );
});

it("absent observations leave gaps, not zeros or an empty chart", () => {
  const empty = reply("empty", {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  expect(buildTraceSpec(readTrace([]))).toBeUndefined();
  expect(buildTraceSpec(readTrace([empty, compaction]))).toBeUndefined();
  const spec = buildTraceSpec(readTrace([empty, reply("priced"), compaction]));
  if (!spec) expect.fail("Missing spec");
  for (const { marks } of spec.panels) {
    if (marks[0]?.type !== "line") expect.fail("Expected line content");
    expect(marks[0].y[0]).toBeNull();
    if (marks[1]?.type !== "rule") expect.fail("Expected rule content");
    expect(marks[1].x).toBe(2.5);
  }
});

it("a long trace preserves actual spikes and cache drops within the dashboard limits", () => {
  const entries: SessionEntry[] = [];
  for (let n = 1; n <= 4000; n++) {
    entries.push(
      reply(String(n), {
        ...usage,
        cacheRead: n === 25 ? 0 : 50,
        cost: { ...usage.cost, total: n === 15 ? 12 : 0.5 },
      }),
    );
    if (n % 10 === 0) entries.push({ ...compaction, id: `compact-${n}`, parentId: String(n) });
  }
  const spec = buildTraceSpec(readTrace(entries));
  if (!spec) expect.fail("Missing spec");
  expect(spec.subtitle).toMatch(/sampled.*last 12/);
  expect(spec.metrics.map((metric) => metric.value)).toStrictEqual([4000, 400, 12]);
  expect(spec.panels).toHaveLength(4);
  for (const { x, marks, yAxis } of spec.panels) {
    expect(x.length).toBeLessThanOrEqual(240);
    expect(x[0]).toBe(1);
    expect(x.at(-1)).toBe(4000);
    expect(marks).toHaveLength(13);
    expect(marks[1]).toMatchObject({ type: "rule", x: 3890.5 });
    expect(marks.at(-1)).toMatchObject({ type: "rule", x: 4000.5 });
    for (const rule of marks.slice(1)) {
      if (rule.type !== "rule") expect.fail("Expected rule content");
      expect(x).toContain(rule.x - 0.5);
      if (rule.x < 4000) expect(x).toContain(rule.x + 0.5);
    }
    if (marks[0]?.type !== "line") expect.fail("Expected line content");
    expect(marks[0].y.length).toBe(x.length);
    if (yAxis.format === "currency") expect(marks[0].y[x.indexOf(15)]).toBe(12);
    if (yAxis.format === "percent") expect(marks[0].y[x.indexOf(25)]).toBe(0);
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
      expect(context).toBe(ctx);
      state.opened.push(tab);
    },
  );
  const command = commands.get("trace");
  if (!command) expect.fail("Missing command");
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
        if (typeof choice === "string") expect(options).toContain(choice);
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

it("/trace opens Trace and shares one snapshot across rows, chart and picker", async () => {
  const { state, ctx, run } = fakePi();
  await run();
  const tab = traceTab(ctx);
  expect(tab.label).toBe("Trace");
  expect(state.opened).toStrictEqual([tab.label]);
  expect(state.reads).toBe(0);
  const page = await tab.load(new AbortController().signal);
  expect(page.metrics).toStrictEqual([
    ["Requests", "2"],
    ["Compactions", "1"],
    ["Peak request cost", "#1 · $0.500"],
  ]);
  const rows = page.sections[0]!.rows;
  expect(rows[0]!.amount).toBe(100);
  expect(rows[0]!.detail!).toMatch(/50% cached/);
  expect(rows[0]!.value).toBe("$0.500");
  expect(rows[1]!.label).toMatch(/Compaction after #1/);
  expect(rows[1]!.value).toBe("~80k tokens before");
  expect(rows[2]!.label).toMatch(/#2/);
  expect(page.chart?.panels[0]).toMatchObject({
    x: [1, 2],
    marks: [
      { type: "line", y: [100, 50] },
      { type: "rule", x: 1.5 },
    ],
  });
  expect(JSON.stringify(page)).not.toMatch(/private/);
  if (!page.action) expect.fail("Missing page.action");
  expect(await page.action.run()).toBeUndefined();
  expect(state.dialogs[0]!.title).toMatch(/events 1–3/);
  expect(state.reads).toBe(1);
  expect(state.notices).toStrictEqual([]);
});

it("Trace can browse without a chart and closes after a successful move", async () => {
  const { ctx, state } = fakePi([compaction, { ...compaction, id: "second" }]);
  const page = await traceTab(ctx).load(new AbortController().signal);
  expect(page.chart).toBeUndefined();
  if (!page.action) expect.fail("Missing page.action");
  state.confirm = true;
  state.choices.push(0, "Move session here…");
  expect(await page.action.run()).toBe("close");
  expect(state.moves).toStrictEqual([["compact", { summarize: false }]]);
});

it("an empty Trace tab has no chart or picker", async () => {
  const { ctx } = fakePi([]);
  const page = await traceTab(ctx).load(new AbortController().signal);
  expect(page.warning!).toMatch(/No assistant requests/);
  expect(page.chart).toBeUndefined();
  expect(page.action).toBeUndefined();
});

it("non-TUI trace commands report the branch summary without opening the dashboard", async () => {
  const { state, run } = fakePi(branch, "print");
  await run();
  await run("events 1");
  expect(state.opened).toStrictEqual([]);
  expect(state.notices).toHaveLength(2);
  for (const message of state.notices) {
    expect(message).toMatch(/2 requests · 1 compaction/);
    expect(message).toMatch(/100 prompt · 50% cached · \$0.500/);
    expect(message).toMatch(/\/trace events/);
  }
  const empty = fakePi([], "print");
  await empty.run();
  expect(empty.state.notices[0]!).toMatch(/No assistant requests/);
});

it("events step through the same snapshot and never navigate just by opening details", async () => {
  const { state, run } = fakePi();
  state.choices.push(0, "Next event", "Previous event", "Move session here…");
  await run("events");
  expect(state.reads).toBe(1);
  expect(state.dialogs[1]!.title).toMatch(/Entry first/);
  expect(state.dialogs[2]!.title).toMatch(/Compaction after #1/);
  expect(state.dialogs[2]!.title).toMatch(/Previous request #1 · prompt 100/);
  expect(state.dialogs[2]!.title).toMatch(/Next request #2 · prompt 50/);
  expect(state.dialogs[3]!.title).toMatch(/Entry first/);
  expect(state.confirmations[0]!).toMatch(/Later entries stay in \/tree/);
  expect(state.moves).toStrictEqual([]);
});

it("events page back and distinguish two compactions at the same boundary", async () => {
  const entries = [
    compaction,
    { ...compaction, id: "second" },
    ...Array.from({ length: 8 }, (_, i) => reply(String(i))),
  ];
  const { state, run } = fakePi(entries);
  state.choices.push("Older events", 1, "Next event", "Back to events");
  await run("events");
  expect(state.dialogs[2]!.title).toMatch(/Entry second/);
  expect(state.dialogs[3]!.title).toMatch(/Entry 0/);
  expect(state.dialogs[4]!.title).toMatch(/events 3–10/);
  expect(state.reads).toBe(1);
  expect(buildTraceSpec(readTrace(entries))?.panels[0]?.marks.length).toBe(2);
});

it("the picker never offers to move to a tool call or the current leaf", async () => {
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
  expect(state.dialogs[0]?.title).toMatch(/Entry tool-call/);
  expect(state.dialogs[1]?.title).toMatch(/Entry stop-with-call/);
  expect(state.dialogs[2]?.title).toMatch(/Entry leaf/);
  for (const dialog of state.dialogs) expect(dialog.options).not.toContain("Move session here…");
  expect(state.moves).toStrictEqual([]);
});

it("a move requires explicit confirmation, an idle Pi and an unchanged branch", async () => {
  const { state, ctx, run } = fakePi();
  ctx.ui.confirm = async () => {
    state.idle = false;
    return true;
  };
  state.choices.push("Move session here…");
  await run("events 1");
  expect(state.moves).toStrictEqual([]);
  state.idle = true;
  ctx.ui.confirm = async () => {
    state.leaf = "changed";
    return true;
  };
  state.choices.push("Move session here…");
  await run("events 1");
  expect(state.moves).toStrictEqual([]);
  state.leaf = "last";
  ctx.ui.confirm = async () => true;
  state.choices.push("Next event", "Move session here…");
  await run("events 1");
  expect(state.moves).toStrictEqual([["compact", { summarize: false }]]);
});
