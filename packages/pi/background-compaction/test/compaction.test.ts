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

function fixture(enabled = true) {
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
  const ctx = {
    mode: "tui",
    ui: {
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
    getSettings: () => ({ compaction: { ...settings, enabled } }),
    getThinkingLevel: () => "off",
  } as unknown as ExtensionAPI);
  function emit(name: string, event: unknown = {}) {
    const handler = handlers.get(name);
    assert.ok(handler);
    return handler(event, ctx);
  }
  function turn() {
    assert.equal(
      emit("turn_end", { message: { role: "assistant", stopReason: "stop" } }),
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
  return { turn, compact, emit, reply, branch, signals, notices, statuses };
}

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
