import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionAPI,
  SessionEntry,
  SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";
import { buildSessionContext } from "@earendil-works/pi-coding-agent";

import { preparationStart, prepareCheckpoint } from "../src/checkpoint.ts";
import backgroundCompaction from "../src/index.ts";

const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 5 };
const timestamp = new Date(0).toISOString();
function user(id: string, parentId: string | null): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: { role: "user", content: id.repeat(100), timestamp: 0 },
  };
}

function assistant(id: string, parentId: string, input: number): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: {
      role: "assistant",
      model: "test",
      provider: "test",
      api: "openai-responses",
      timestamp: 0,
      stopReason: "stop",
      content: [{ type: "text", text: "OK" }],
      usage: {
        input,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 1,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  };
}

function fixture(
  enabled = true,
  keepRecentTokens = 5,
  idle = false,
  idleSetting?: unknown,
  reserves: {
    reserveTokens?: number;
    modelOverrides?: Record<string, { reserveTokens: number }>;
  } = settings,
) {
  const handlers = new Map<
    string,
    (event: unknown, ctx: unknown) => Promise<SessionBeforeCompactResult | undefined> | undefined
  >();
  const branch = [user("a", null), user("b", "a")];
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  const reply = { promise, resolve, reject };
  const signals: AbortSignal[] = [];
  const notices: string[] = [];
  const statuses: (string | undefined)[] = [];
  const widgets: (string[] | undefined)[] = [];
  let command!: (args: string) => Promise<void>;
  let manual = false;
  const usage = { tokens: 8000, contextWindow: 11000 };
  const calls: string[] = [];
  const ctx = {
    isIdle: () => true,
    hasPendingMessages: () => false,
    compact(options: { customInstructions?: string; onComplete: () => void }) {
      manual = true;
      if (options.customInstructions) {
        calls.push(options.customInstructions);
        void Promise.resolve(
          emit("session_before_compact", {
            preparation: {
              settings: { ...settings, keepRecentTokens },
              tokensBefore: usage.tokens,
            },
            branchEntries: branch,
            reason: "manual",
            signal: new AbortController().signal,
            customInstructions: options.customInstructions,
          }),
        ).then(async (result) => {
          if (result?.compaction)
            await emit("session_compact", {
              fromExtension: true,
              compactionEntry: result.compaction,
            });
          options.onComplete();
        });
      }
    },
    mode: "tui",
    ui: {
      setWidget(_key: string, value: string[] | undefined) {
        widgets.push(value);
      },
      setStatus(_key: string, value: string | undefined) {
        statuses.push(value);
      },
      notify(message: string) {
        notices.push(message);
      },
    },
    model: { provider: "test", id: "test", contextWindow: 11000 },
    getContextUsage: () => usage,
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
      getHeader: () => ({}),
      getSessionId: () => "test",
      getSessionDir: () => "/sessions/test",
    },
    modelRegistry: {
      streamSimple(_model: unknown, _context: unknown, options: { signal: AbortSignal }) {
        signals.push(options.signal);
        return {
          result: async () => ({
            stopReason: "stop",
            content: [{ type: "text", text: await reply.promise }],
          }),
        };
      },
    },
  };
  backgroundCompaction({
    on: handlers.set.bind(handlers),
    registerFlag() {},
    getFlag: (name: string) => name === "background-compaction-idle" && idle,
    registerCommand(
      name: string,
      options: { handler: (args: string, context: typeof ctx) => Promise<void> },
    ) {
      assert.equal(name, "background-compaction");
      command = (args) => options.handler(args, ctx);
    },
    getSettings: () => ({
      compaction: { ...reserves, enabled, keepRecentTokens },
      backgroundCompaction: { idle: idleSetting },
    }),
    getThinkingLevel: () => "off",
  } as unknown as ExtensionAPI);
  function emit(name: string, event: unknown = {}) {
    const handler = handlers.get(name);
    assert.ok(handler);
    return handler(event, ctx);
  }
  function turn() {
    assert.equal(
      emit("turn_end", { entries: [], message: { role: "assistant", stopReason: "stop" } }),
      undefined,
    );
  }
  function compact(reason = "threshold", tokensBefore = 10100) {
    return emit("session_before_compact", {
      preparation: { settings, tokensBefore },
      branchEntries: branch,
      reason,
      signal: new AbortController().signal,
    });
  }
  return {
    turn,
    compact,
    emit,
    reply,
    branch,
    signals,
    notices,
    statuses,
    widgets,
    command,
    manual: () => manual,
    ctx,
    usage,
    calls,
  };
}

test("test thresholds accept tokens, k and percentages and reject invalid limits without replacing the job", async () => {
  const host = fixture();
  await host.command("thresholds 1.5k 80%");
  await host.command("status");
  assert.match(host.notices.at(-1) ?? "", /prepare 1500 · apply 8800/);
  for (const invalid of [
    "0 200",
    "100 100",
    "4k 2k",
    "1k 10001",
    "1k",
    "-1 2",
    "1 2 3",
    "1foo 9",
  ]) {
    await host.command("thresholds " + invalid);
    assert.match(host.notices.at(-1) ?? "", /use thresholds/);
  }
  assert.equal(host.signals.length, 1);
  assert.equal(host.signals[0]?.aborted, false);
  await host.command("cancel");
  assert.equal(host.signals[0]?.aborted, true);
  await host.command("status");
  assert.match(host.notices.at(-1) ?? "", /idle .*prepare 5000 · apply 10000 .*defaults/);
});

test("prepare and apply reuse the summary for the requested manual compaction", async () => {
  const host = fixture();
  await host.command("prepare");
  host.reply.resolve("## Goal\nManual checkpoint");
  await host.command("apply");
  assert.ok(host.manual());
  assert.equal((await host.compact("manual"))?.compaction?.summary, "## Goal\nManual checkpoint");
});

test("one test cycle applies below Pi's minimum history and confirms the persisted boundary", async () => {
  const host = fixture(true, 20000);
  await host.command("thresholds 100 200");
  host.reply.resolve("## Goal\nSmall history");
  host.branch.push(user("c", "b"));
  const event = { entries: [], message: { role: "assistant", stopReason: "stop" } };
  const result = (await host.emit("turn_end", event)) as
    | { entries?: { summary: string; firstKeptEntryId: string }[] }
    | undefined;
  const draft = result?.entries?.[0];
  assert.ok(draft);
  assert.equal(draft.firstKeptEntryId, "b");
  host.branch.push({
    ...draft,
    type: "compaction",
    timestamp,
    id: "d",
    parentId: "c",
    tokensBefore: 8000,
    fromHook: true,
  });
  await host.emit("agent_end");
  assert.match(
    host.widgets.at(-1)?.join(" ") ?? "",
    /Before prepare .*original intact.*Before apply .*1 new.*After apply .*verified.*1\/1 new kept/,
  );
  await host.command("stats");
  assert.match(host.notices.at(-1) ?? "", /1 prepared · 1 applied/);
  await host.command("status");
  assert.match(host.notices.at(-1) ?? "", /defaults/);
});

test("the test shortcut shows all phases, never verifies a missing write, and clears on reset", async () => {
  const host = fixture(true, 20000);
  await host.command("test");
  assert.match(host.widgets.at(-1)?.[0] ?? "", /Before prepare/);
  host.reply.resolve("## Goal\nSummary");
  await host.emit("turn_end", { entries: [], message: { role: "assistant", stopReason: "stop" } });
  assert.match(host.widgets.at(-1)?.[3] ?? "", /Not applied/);
  await host.emit("agent_end");
  assert.doesNotMatch(host.widgets.at(-1)?.join(" ") ?? "", /✓ verified/);
  await host.command("defaults");
  assert.equal(host.widgets.at(-1), undefined);
});

test("short history apply queues a draft; defaults cancels it without calling Pi compact", async () => {
  const host = fixture(true, 20000);
  await host.command("prepare");
  await host.command("apply");
  assert.equal(host.manual(), false);
  await host.command("status");
  assert.match(host.notices.at(-1) ?? "", /queued/);
  await host.command("defaults");
  assert.ok(host.signals[0]?.aborted);
  host.turn();
});

test("a finished summary remains visible until applied and the next prompt clears the receipt", async () => {
  const host = fixture();
  host.turn();
  host.reply.resolve("## Goal\nReady");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(host.statuses.at(-1), "Compaction: ready");
  const result = await host.compact();
  assert.ok(result?.compaction);
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  assert.match(host.statuses.at(-1) ?? "", /Background summary applied/);
  await host.emit("before_agent_start");
  assert.equal(host.statuses.at(-1), undefined);
});

test("default 500k window prepares at 365k and applies at 425k before Pi compacts", async () => {
  const host = fixture(true, 5, false, undefined, {});
  host.usage.contextWindow = 500000;
  host.branch.push(assistant("seed", "b", 5000));
  host.usage.tokens = 364999;
  host.turn();
  assert.equal(host.signals.length, 0);
  host.branch.push(user("more", "seed"), assistant("anchor", "more", 364999));
  host.usage.tokens = 365000;
  host.turn();
  assert.equal(host.signals.length, 1);
  host.reply.resolve("## Goal\nKeep this");
  host.usage.tokens = 424999;
  host.turn();
  host.usage.tokens = 425000;
  const result = await host.emit("turn_end", {
    entries: [],
    message: { role: "assistant", stopReason: "stop" },
  });
  assert.partialDeepStrictEqual(result, {
    entries: [{ type: "compaction", firstKeptEntryId: "anchor", tokensBefore: 425000 }],
  });
});

test("a jump past the early ceiling can prepare and apply on the same turn", async () => {
  const host = fixture(true, 5, false, undefined, {});
  host.usage.contextWindow = 500000;
  host.usage.tokens = 430000;
  host.branch.push(assistant("anchor", "b", 429900));
  host.reply.resolve("## Goal\nLarge jump");
  const result = await host.emit("turn_end", {
    entries: [],
    message: { role: "assistant", stopReason: "stop" },
  });
  assert.partialDeepStrictEqual(result, {
    entries: [{ type: "compaction", firstKeptEntryId: "anchor", tokensBefore: 430000 }],
  });
});

test("explicit reserves take precedence and small windows keep Pi's earlier threshold", async () => {
  for (const [window, reserves, apply] of [
    [500000, {}, 425000],
    [500000, { reserveTokens: 16384 }, 483616],
    [500000, { reserveTokens: 0 }, 500000],
    [
      500000,
      { reserveTokens: 20000, modelOverrides: { "test/test": { reserveTokens: 50000 } } },
      450000,
    ],
    [64000, {}, 47616],
  ] as const) {
    const host = fixture(true, 5, false, undefined, reserves);
    host.usage.contextWindow = window;
    await host.command("status");
    assert.ok(host.notices.at(-1)?.includes(`apply ${apply} ·`));
  }
});

test("preparation starts halfway through the remaining cycle, at most 60k early", () => {
  assert.equal(preparationStart(160000, 10000), 100000);
  assert.equal(preparationStart(160000, 80000), 120000);
  assert.equal(preparationStart(160000, 130000), 145000);
  assert.equal(preparationStart(1000000), 940000);
  assert.equal(preparationStart(10001), 5001);
});

test("one non-blocking request keeps the original boundary and all later messages", async () => {
  const host = fixture();
  host.turn();
  host.turn();
  assert.equal(host.signals.length, 1);
  host.branch.push(user("c", "b"));
  const waiting = host.compact();
  host.reply.resolve("## Goal\nSummary of A");
  const result = (await waiting)?.compaction;
  assert.ok(result);
  assert.equal(result.tokensBefore, 10100);
  assert.equal(result.firstKeptEntryId, "b");
  const entry = {
    ...result,
    type: "compaction" as const,
    id: "d",
    parentId: "c",
    timestamp,
    fromHook: true,
  };
  const messages = buildSessionContext([...host.branch, entry]).messages;
  assert.deepEqual(
    messages.map((message) => (message.role === "user" ? message.content : message.role)),
    ["compactionSummary", "b".repeat(100), "c".repeat(100)],
  );
  await host.emit("session_compact", { fromExtension: true, compactionEntry: entry });
  assert.match(host.notices.join(" "), /applied/);
});

test("another checkpoint carries the previous summary and file lists forward", () => {
  const prepared = prepareCheckpoint(
    [
      user("a", null),
      user("b", "a"),
      {
        type: "compaction",
        id: "c",
        parentId: "b",
        timestamp,
        summary: "earlier",
        tokensBefore: 10000,
        firstKeptEntryId: "b",
        fromHook: true,
        details: { modifiedFiles: ["index.ts"] },
      },
      user("d", "c"),
    ],
    settings,
    8000,
  );
  assert.equal(prepared?.previousSummary, "earlier");
  assert.equal(prepared?.firstKeptEntryId, "d");
  assert.equal(prepared?.messagesToSummarize.length, 1);
  assert.ok(prepared?.fileOps.edited.has("index.ts"));
});

test("waits half the remaining cycle and retains the measured response, not Pi's original tail", async () => {
  const host = fixture(true, 20000);
  host.branch.push(assistant("first", "b", 7400));
  host.turn();
  assert.equal(host.signals.length, 0);
  host.usage.tokens = 8701;
  host.branch.push(user("q", "first"), assistant("second", "q", 8700));
  host.turn();
  assert.equal(host.signals.length, 1);
  host.reply.resolve("## Goal\nMerged history");
  const result = await host.emit("session_before_compact", {
    reason: "threshold",
    branchEntries: host.branch,
    preparation: { settings: { ...settings, keepRecentTokens: 20000 }, tokensBefore: 10001 },
    signal: new AbortController().signal,
  });
  assert.equal(result?.compaction?.firstKeptEntryId, "second");
});

test("replaces a stale in-flight summary before the threshold and ignores its completion", async () => {
  const host = fixture();
  host.branch.push(assistant("first", "b", 1000));
  host.usage.tokens = 5600;
  host.branch.push(user("middle", "first"), assistant("anchor", "middle", 5500));
  host.turn();
  assert.equal(host.signals.length, 1);
  host.usage.tokens = 9700;
  host.branch.push(user("more", "anchor"), assistant("later", "more", 9600));
  host.turn();
  assert.equal(host.signals.length, 2);
  assert.ok(host.signals[0]?.aborted);
  host.reply.resolve("## Goal\nNew snapshot");
  const result = await host.compact();
  assert.equal(result?.compaction?.firstKeptEntryId, "later");
});

test("malformed summaries retry on a new snapshot only, at most twice per cycle", async () => {
  const host = fixture();
  host.turn();
  host.reply.resolve("I continued the task instead of summarizing.");
  await new Promise<void>((resolve) => setImmediate(resolve));
  host.turn();
  assert.equal(host.signals.length, 1);
  host.branch.push(user("c", "b"));
  host.turn();
  await new Promise<void>((resolve) => setImmediate(resolve));
  host.branch.push(user("d", "c"));
  host.turn();
  assert.equal(host.signals.length, 2);
  assert.equal(await host.compact(), undefined);
});

test("the cache safety margin skips a stale request until a fresh response", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = fixture();
  Object.assign(host.ctx.model, { promptCache: { short: 90, long: 90 } });
  await host.emit("context_with_system", { messages: [] });
  t.mock.timers.tick(61000);
  host.turn();
  assert.equal(host.signals.length, 0);
  await host.emit("context_with_system", { messages: [] });
  host.turn();
  assert.equal(host.signals.length, 1);
  await host.emit("session_shutdown");
});

async function largeSession(enabled: boolean, idleSetting?: unknown) {
  const host = fixture(true, 5, enabled, idleSetting);
  Object.assign(host.ctx.model, {
    contextWindow: 500000,
    promptCache: { short: 3600, long: 3600 },
  });
  host.usage.contextWindow = 500000;
  host.usage.tokens = 220001;
  host.branch.push(assistant("anchor", "b", 220000));
  await host.emit("context_with_system", { messages: [] });
  host.turn();
  await host.emit("agent_settled");
  return host;
}

test("persistent idle opt-in requires boolean true and works without the CLI flag", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const on = await largeSession(false, true);
  const off = await largeSession(false, "true");
  await on.command("status");
  assert.match(on.notices.at(-1) ?? "", /idle compaction on/);
  await off.command("status");
  assert.match(off.notices.at(-1) ?? "", /idle compaction off/);
  t.mock.timers.tick(3240000);
  assert.equal(on.signals.length, 1);
  assert.equal(off.signals.length, 0);
  await on.emit("session_shutdown");
});

test("idle mode is off by default and cancels on shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const disabled = await largeSession(false);
  const closed = await largeSession(true);
  await closed.emit("session_shutdown");
  t.mock.timers.tick(3600000);
  assert.equal(disabled.signals.length, 0);
  assert.equal(closed.signals.length, 0);
});

test("idle preparation runs at 90% and applies only on the next cold prompt", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = await largeSession(true);
  t.mock.timers.tick(3240000 - 1);
  assert.equal(host.signals.length, 0);
  t.mock.timers.tick(1);
  assert.equal(host.signals.length, 1);
  host.reply.resolve("## Goal\nCold resume");
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(360000);
  assert.equal(host.manual(), false);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.calls.length, 1);
  assert.match(host.notices.at(-1) ?? "", /applied/);
  await host.emit("input", { text: "Again" });
  assert.equal(host.calls.length, 1);
});

test("early return cancels idle-only preparation without calling compact", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = await largeSession(true);
  t.mock.timers.tick(3240000);
  await host.emit("input", { text: "Already back" });
  assert.ok(host.signals[0]?.aborted);
  assert.equal(host.manual(), false);
});

test("a cold return never waits for a late idle timer or triggers a paid fallback", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = await largeSession(true);
  t.mock.timers.tick(3240000);
  assert.equal(host.signals.length, 1);
  // Simulate sleep: the wall clock advanced but the timeout callback has not run.
  t.mock.timers.setTime(3601001);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.calls.length, 0);
  assert.ok(host.signals[0]?.aborted);
});

test("idle resume rechecks background work before applying a ready summary", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = await largeSession(true);
  t.mock.timers.tick(3240000);
  host.reply.resolve("## Goal\nDo not apply");
  await new Promise<void>((resolve) => setImmediate(resolve));
  host.branch.push({
    type: "custom",
    id: "active",
    parentId: "anchor",
    timestamp,
    customType: "subagents-record",
    data: { id: "sub", sessionId: "test", status: "running" },
  });
  t.mock.timers.tick(360000);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.calls.length, 0);
  assert.ok(host.signals[0]?.aborted);
});

test("an idle return reuses an existing warm checkpoint without starting another request", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = fixture(true, 5, true);
  Object.assign(host.ctx.model, {
    contextWindow: 500000,
    promptCache: { short: 3600, long: 3600 },
  });
  host.usage.contextWindow = 500000;
  host.usage.tokens = 460001;
  host.branch.push(
    assistant("earlier", "b", 300000),
    user("next", "earlier"),
    assistant("last", "next", 460000),
  );
  await host.emit("context_with_system", { messages: [] });
  host.turn();
  host.reply.resolve("## Goal\nReuse");
  await new Promise<void>((resolve) => setImmediate(resolve));
  await host.emit("agent_settled");
  t.mock.timers.tick(3600000);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.signals.length, 1);
  assert.equal(host.calls.length, 1);
  assert.match(host.notices.at(-1) ?? "", /applied/);
});

test("disabled automatic compaction sends no requests", () => {
  const host = fixture(false);
  host.turn();
  assert.equal(host.signals.length, 0);
});

for (const reason of [
  "manual",
  "overflow",
  "growth",
  "edit",
  "branch",
  "model_select",
  "session_shutdown",
]) {
  test(`${reason} invalidates the checkpoint and leaves Pi in control`, async () => {
    const host = fixture();
    host.turn();
    if (reason === "edit")
      host.branch.push({
        type: "context_edit",
        id: "edit",
        parentId: "b",
        timestamp,
        targetId: "a",
        replacement: null,
      });
    if (reason === "branch") host.branch[1] = user("x", "a");
    if (reason === "model_select" || reason === "session_shutdown") await host.emit(reason);
    assert.equal(
      await host.compact(
        reason === "manual" || reason === "overflow" ? reason : "threshold",
        reason === "growth" ? 13000 : 10100,
      ),
      undefined,
    );
    assert.ok(host.signals[0]?.aborted);
  });
}

test("timeouts abort the stream and release a waiting compaction", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = fixture();
  host.turn();
  const waiting = host.compact();
  t.mock.timers.tick(120000);
  assert.equal(await waiting, undefined);
  assert.ok(host.signals[0]?.aborted);
});

test("provider failures fall back without retrying every turn", async () => {
  const host = fixture();
  host.turn();
  host.reply.reject(new Error("provider unavailable"));
  assert.equal(await host.compact(), undefined);
  host.turn();
  assert.equal(host.signals.length, 1);
});
