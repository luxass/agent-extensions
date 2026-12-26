import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("cache lifetime uses seconds from only the selected Pi retention tier", (t) => {
  const previous = process.env.PI_CACHE_RETENTION;
  t.onTestFinished(() => {
    if (previous === undefined) delete process.env.PI_CACHE_RETENTION;
    else process.env.PI_CACHE_RETENTION = previous;
  });
  delete process.env.PI_CACHE_RETENTION;
  const { ctx } = fixture();
  expect(cacheLifetimeMs(ctx)).toBeUndefined();
  if (!ctx.model) expect.fail("Missing ctx.model");
  ctx.model.promptCache = { short: 300, long: 3600 };
  expect(cacheLifetimeMs(ctx)).toBe(300_000);
  process.env.PI_CACHE_RETENTION = "long";
  expect(cacheLifetimeMs(ctx)).toBe(3_600_000);
  ctx.model.promptCache = { short: 300 };
  expect(cacheLifetimeMs(ctx)).toBeUndefined();
  process.env.PI_CACHE_RETENTION = "none";
  expect(cacheLifetimeMs(ctx)).toBe(0);
});

it("request retention reads only API cache fields and uses the last marked prefix", () => {
  expect(requestCacheLifetimeMs({ prompt_cache_options: { ttl: "30m" } })).toBe(30 * minute);
  expect(requestCacheLifetimeMs({ prompt_cache_retention: "24h" })).toBe(24 * 60 * minute);
  expect(requestCacheLifetimeMs({ prompt_cache_options: { mode: "explicit" } })).toBe(0);
  const marker = { cache_control: { type: "ephemeral", ttl: "1h" } };
  expect(requestCacheLifetimeMs({ system: [marker] })).toBe(60 * minute);
  expect(requestCacheLifetimeMs({ tools: [marker] })).toBe(60 * minute);
  expect(requestCacheLifetimeMs({ tools: [{ input_schema: marker }] })).toBeUndefined();
  expect(
    requestCacheLifetimeMs({
      system: [marker],
      messages: [{ content: [{ cache_control: { type: "ephemeral" } }] }],
    }),
  ).toBe(5 * minute);
  expect(requestCacheLifetimeMs({ messages: [{ content: [{ input: marker }] }] })).toBeUndefined();
  expect(requestCacheLifetimeMs({ prompt_cache_options: { ttl: "100d" } })).toBeUndefined();
  expect(requestCacheLifetimeMs(null)).toBeUndefined();
});

it("unknown lifetime starts the fallback hour now, not at request start", () => {
  expect(idleWindow(undefined, 0, 100 * minute)).toStrictEqual({
    start: 154 * minute,
    expires: 160 * minute,
  });
});

it("known lifetimes count from request start and require at least half an hour", () => {
  for (const ttl of [0, 5 * minute, 30 * minute - 1]) {
    expect(idleWindow(ttl, minute, minute)).toBeUndefined();
  }
  expect(idleWindow(30 * minute, minute, 2 * minute)).toStrictEqual({
    start: 28 * minute,
    expires: 31 * minute,
  });
});

it("after 90% prepare immediately only if at least 30 seconds remain", () => {
  const expires = 60 * minute;
  expect(idleWindow(expires, 0, expires - 30_000)).toStrictEqual({
    start: expires - 30_000,
    expires,
  });
  for (const now of [expires - 29_999, expires, expires + 1]) {
    expect(idleWindow(expires, 0, now)).toBeUndefined();
  }
});

it("the latest assistant needs 200k measured input including both cache counters, not output", () => {
  const { ctx, branch, message } = fixture();
  branch.push({ type: "usage" }, { type: "custom" });
  expect(idleAnchor(ctx)).toBe("latest");
  message.usage.input -= 1;
  expect(idleAnchor(ctx)).toBeUndefined();
  message.usage.input = Number.NaN;
  expect(idleAnchor(ctx)).toBeUndefined();
});

it("never fall back to an older reply after an incomplete turn or model change", () => {
  const { ctx, message } = fixture();
  for (const reason of ["error", "aborted", "pending", "deferred", "toolUse", "length"]) {
    message.stopReason = reason;
    expect(idleAnchor(ctx), reason).toBeUndefined();
  }
  message.stopReason = "stop";
  message.content = [{ type: "toolCall", text: "" }];
  expect(idleAnchor(ctx)).toBeUndefined();
  message.content = [{ type: "text", text: "done" }];
  message.provider = "other";
  expect(idleAnchor(ctx)).toBeUndefined();
  message.provider = "test";
  message.model = "other";
  expect(idleAnchor(ctx)).toBeUndefined();
});

it("a new message or context rewrite invalidates the previous anchor", () => {
  const changes = ["message", "custom_message", "compaction", "branch_summary", "context_edit"];
  for (const type of changes) {
    const { ctx, branch } = fixture();
    branch.push({ type, message: { role: "user" } });
    expect(idleAnchor(ctx), type).toBeUndefined();
  }
});

it("queued messages and child sessions block idle preparation", () => {
  const { ctx, state } = fixture();
  state.pending = true;
  expect(idleAnchor(ctx)).toBeUndefined();
  state.pending = false;
  state.parentSession = "/pi/sessions/project/main.jsonl";
  expect(idleAnchor(ctx)).toBeUndefined();
  state.parentSession = "";
  state.directory = "/pi/subagents/main";
  expect(idleAnchor(ctx)).toBeUndefined();
});

it("use the last session-wide record per subagent, including continuations", () => {
  const { ctx, record } = fixture();
  record("a", "queued");
  expect(idleAnchor(ctx)).toBeUndefined();
  record("b", "running");
  record("a", "completed");
  expect(idleAnchor(ctx)).toBeUndefined();
  record("b", "stopping");
  expect(idleAnchor(ctx)).toBeUndefined();
  record("b", "stopped");
  record("c", "running", "other-session");
  expect(idleAnchor(ctx)).toBe("latest");
  record("a", "running");
  expect(idleAnchor(ctx)).toBeUndefined();
  record("a", "interrupted");
  expect(idleAnchor(ctx)).toBe("latest");
});
