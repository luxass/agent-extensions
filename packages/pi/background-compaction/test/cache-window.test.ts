import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { cacheLifetimeMs, idleWindow, requestCacheLifetimeMs } from "../src/cache-window.ts";
import { idleAnchor } from "../src/idle-compaction.ts";

const minute = 60_000;

function assistant(id: string) {
  return {
    type: "message",
    id,
    message: {
      role: "assistant",
      provider: "test",
      model: "large",
      stopReason: "stop",
      content: [{ type: "text", text: "done" }],
      usage: { input: 100_000, cacheRead: 90_000, cacheWrite: 10_000, output: 1000 },
    },
  };
}

function fixture() {
  const latest = assistant("latest");
  const branch: unknown[] = [assistant("older"), latest];
  const records: unknown[] = [];
  const state = { pending: false, parentSession: "", directory: "/pi/sessions/project" };
  const ctx = {
    model: { provider: "test", id: "large" },
    hasPendingMessages: () => state.pending,
    sessionManager: {
      getSessionId: () => "main",
      getHeader: () => ({ parentSession: state.parentSession }),
      getSessionDir: () => state.directory,
      getBranch: () => branch,
      getEntries: () => [...branch, ...records],
    },
  } as unknown as ExtensionContext;
  function record(id: string, status: string, sessionId = "main") {
    records.push({
      type: "custom",
      customType: "subagents-record",
      data: { id, status, sessionId },
    });
  }
  return { ctx, state, branch, message: latest.message, record };
}

test("cache lifetime uses seconds from only the selected Pi retention tier", (t) => {
  const previous = process.env.PI_CACHE_RETENTION;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CACHE_RETENTION;
    else process.env.PI_CACHE_RETENTION = previous;
  });
  delete process.env.PI_CACHE_RETENTION;
  const { ctx } = fixture();
  assert.equal(cacheLifetimeMs(ctx), undefined);
  assert.ok(ctx.model);
  ctx.model.promptCache = { short: 300, long: 3600 };
  assert.equal(cacheLifetimeMs(ctx), 300_000);
  process.env.PI_CACHE_RETENTION = "long";
  assert.equal(cacheLifetimeMs(ctx), 3_600_000);
  ctx.model.promptCache = { short: 300 };
  assert.equal(cacheLifetimeMs(ctx), undefined);
  process.env.PI_CACHE_RETENTION = "none";
  assert.equal(cacheLifetimeMs(ctx), 0);
});

test("request retention reads only API cache fields and uses the last marked prefix", () => {
  assert.equal(requestCacheLifetimeMs({ prompt_cache_options: { ttl: "30m" } }), 30 * minute);
  assert.equal(requestCacheLifetimeMs({ prompt_cache_retention: "24h" }), 24 * 60 * minute);
  assert.equal(requestCacheLifetimeMs({ prompt_cache_options: { mode: "explicit" } }), 0);
  const marker = { cache_control: { type: "ephemeral", ttl: "1h" } };
  assert.equal(requestCacheLifetimeMs({ system: [marker] }), 60 * minute);
  assert.equal(requestCacheLifetimeMs({ tools: [marker] }), 60 * minute);
  assert.equal(requestCacheLifetimeMs({ tools: [{ input_schema: marker }] }), undefined);
  assert.equal(
    requestCacheLifetimeMs({
      system: [marker],
      messages: [{ content: [{ cache_control: { type: "ephemeral" } }] }],
    }),
    5 * minute,
  );
  assert.equal(requestCacheLifetimeMs({ messages: [{ content: [{ input: marker }] }] }), undefined);
  assert.equal(requestCacheLifetimeMs({ prompt_cache_options: { ttl: "100d" } }), undefined);
  assert.equal(requestCacheLifetimeMs(null), undefined);
});

test("unknown lifetime starts the fallback hour now, not at request start", () => {
  assert.deepEqual(idleWindow(undefined, 0, 100 * minute), {
    start: 154 * minute,
    expires: 160 * minute,
  });
});

test("known lifetimes count from request start and require at least half an hour", () => {
  for (const ttl of [0, 5 * minute, 30 * minute - 1]) {
    assert.equal(idleWindow(ttl, minute, minute), undefined);
  }
  assert.deepEqual(idleWindow(30 * minute, minute, 2 * minute), {
    start: 28 * minute,
    expires: 31 * minute,
  });
});

test("after 90% prepare immediately only if at least 30 seconds remain", () => {
  const expires = 60 * minute;
  assert.deepEqual(idleWindow(expires, 0, expires - 30_000), { start: expires - 30_000, expires });
  for (const now of [expires - 29_999, expires, expires + 1]) {
    assert.equal(idleWindow(expires, 0, now), undefined);
  }
});

test("the latest assistant needs 200k measured input including both cache counters, not output", () => {
  const { ctx, branch, message } = fixture();
  branch.push({ type: "usage" }, { type: "custom" });
  assert.equal(idleAnchor(ctx), "latest");
  message.usage.input -= 1;
  assert.equal(idleAnchor(ctx), undefined);
  message.usage.input = Number.NaN;
  assert.equal(idleAnchor(ctx), undefined);
});

test("never fall back to an older reply after an incomplete turn or model change", () => {
  const { ctx, message } = fixture();
  for (const reason of ["error", "aborted", "pending", "deferred", "toolUse", "length"]) {
    message.stopReason = reason;
    assert.equal(idleAnchor(ctx), undefined, reason);
  }
  message.stopReason = "stop";
  message.content = [{ type: "toolCall", text: "" }];
  assert.equal(idleAnchor(ctx), undefined);
  message.content = [{ type: "text", text: "done" }];
  message.provider = "other";
  assert.equal(idleAnchor(ctx), undefined);
  message.provider = "test";
  message.model = "other";
  assert.equal(idleAnchor(ctx), undefined);
});

test("a new message or context rewrite invalidates the previous anchor", () => {
  const changes = ["message", "custom_message", "compaction", "branch_summary", "context_edit"];
  for (const type of changes) {
    const { ctx, branch } = fixture();
    branch.push({ type, message: { role: "user" } });
    assert.equal(idleAnchor(ctx), undefined, type);
  }
});

test("queued messages and child sessions block idle preparation", () => {
  const { ctx, state } = fixture();
  state.pending = true;
  assert.equal(idleAnchor(ctx), undefined);
  state.pending = false;
  state.parentSession = "/pi/sessions/project/main.jsonl";
  assert.equal(idleAnchor(ctx), undefined);
  state.parentSession = "";
  state.directory = "/pi/subagents/main";
  assert.equal(idleAnchor(ctx), undefined);
});

test("use the last session-wide record per subagent, including continuations", () => {
  const { ctx, record } = fixture();
  record("a", "queued");
  assert.equal(idleAnchor(ctx), undefined);
  record("b", "running");
  record("a", "completed");
  assert.equal(idleAnchor(ctx), undefined);
  record("b", "stopping");
  assert.equal(idleAnchor(ctx), undefined);
  record("b", "stopped");
  record("c", "running", "other-session");
  assert.equal(idleAnchor(ctx), "latest");
  record("a", "running");
  assert.equal(idleAnchor(ctx), undefined);
  record("a", "interrupted");
  assert.equal(idleAnchor(ctx), "latest");
});
