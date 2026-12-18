import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionAPI,
  SessionEntry,
  SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";
import { buildSessionContext } from "@earendil-works/pi-coding-agent";

import { inPreparationWindow, prepareCheckpoint } from "../src/checkpoint.ts";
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

function fixture(enabled = true, keepRecentTokens = 5) {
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
  const ctx = {
    isIdle: () => true,
    compact() {
      manual = true;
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
    getContextUsage: () => ({ tokens: 8000, contextWindow: 11000 }),
    sessionManager: { getBranch: () => branch },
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
    getFlag: () => false,
    registerCommand(
      name: string,
      options: { handler: (args: string, context: typeof ctx) => Promise<void> },
    ) {
      assert.equal(name, "background-compaction");
      command = (args) => options.handler(args, ctx);
    },
    getSettings: () => ({ compaction: { ...settings, enabled, keepRecentTokens } }),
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
  assert.match(host.notices.at(-1) ?? "", /idle .*prepare 6500 · apply 10000 .*defaults/);
});

test("prepare and apply reuse the summary for the requested manual compaction", async () => {
  const host = fixture();
  await host.command("prepare");
  host.reply.resolve("Manual checkpoint");
  await host.command("apply");
  assert.ok(host.manual());
  assert.equal((await host.compact("manual"))?.compaction?.summary, "Manual checkpoint");
});

test("one test cycle applies below Pi's minimum history and confirms the persisted boundary", async () => {
  const host = fixture(true, 20000);
  await host.command("thresholds 100 200");
  host.reply.resolve("Small history");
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
  host.reply.resolve("Summary");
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
  host.reply.resolve("Ready");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(host.statuses.at(-1), "Compaction: ready");
  const result = await host.compact();
  assert.ok(result?.compaction);
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  assert.match(host.statuses.at(-1) ?? "", /Background summary applied/);
  await host.emit("before_agent_start");
  assert.equal(host.statuses.at(-1), undefined);
});

test("lead time scales down on small windows and never starts at the threshold", () => {
  assert.equal(inPreparationWindow(6499, 10000), false);
  assert.equal(inPreparationWindow(6500, 10000), true);
  assert.equal(inPreparationWindow(939999, 1000000), false);
  assert.equal(inPreparationWindow(940000, 1000000), true);
  assert.equal(inPreparationWindow(10000, 10000), false);
});

test("one non-blocking request keeps the original boundary and all later messages", async () => {
  const host = fixture();
  host.turn();
  host.turn();
  assert.equal(host.signals.length, 1);
  host.branch.push(user("c", "b"));
  const waiting = host.compact();
  host.reply.resolve("Summary of A");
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
