import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

const hour = 3600000;
const prepareAt = 0.9 * hour;

beforeEach((t) => {
  assert.ok("mock" in t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
});

async function largeSession(idle?: unknown, warm = false, payload?: unknown) {
  const host = compactionHost({ idle, contextWindow: 500000, cacheSeconds: 3600 });
  if (warm) {
    host.usage.tokens = 460001;
    host.branch.push(
      assistant("earlier", "b", 300000),
      user("next", "earlier"),
      assistant("anchor", "next", 460000),
    );
  } else {
    host.usage.tokens = 220001;
    host.branch.push(assistant("anchor", "b", 220000));
  }
  await host.emit("context_with_system", { messages: [] });
  if (payload) await host.emit("before_provider_request", { payload });
  host.nonBlockingTurn();
  await host.emit("agent_settled");
  return host;
}

async function resume(host: Awaited<ReturnType<typeof largeSession>>, summary: string) {
  const input = host.emit("input", { text: "Continue" });
  const call = host.calls[0];
  assert.ok(call?.customInstructions);
  const result = await host.compact("manual", host.usage.tokens, call.customInstructions);
  assert.equal(result?.compaction?.summary, summary);
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  call.onComplete();
  await input;
  assert.match(host.statuses.at(-1) ?? "", /applied/);
  assert.equal(host.requests.length, 1);
  assert.deepEqual(host.notices, []);
}

test("an aborted settlement never schedules a paid idle request", async (t) => {
  const host = compactionHost({ idle: true, contextWindow: 500000, cacheSeconds: 3600 });
  host.usage.tokens = 220001;
  host.branch.push(assistant("anchor", "b", 220000));
  await host.emit("context_with_system", { messages: [] });
  await host.emit("agent_settled", { aborted: true });
  t.mock.timers.tick(hour);
  assert.equal(host.requests.length, 0);
});

test("request-specific retention overrides the model and resets on the next prompt", async (t) => {
  const host = await largeSession(true, false, { prompt_cache_options: { ttl: "30m" } });
  t.mock.timers.tick(prepareAt / 2);
  assert.equal(host.requests.length, 1);
  await host.emit("input", { text: "early" });
  assert.ok(host.requests[0]?.signal.aborted);
  await host.emit("context_with_system", { messages: [] });
  await host.emit("agent_settled");
  t.mock.timers.tick(prepareAt / 2);
  assert.equal(host.requests.length, 1);
  t.mock.timers.tick(prepareAt / 2);
  assert.equal(host.requests.length, 2);
  await host.emit("session_shutdown");
});

test("an explicit-only cache request does not arm an idle timer", async (t) => {
  const host = await largeSession(true, false, { prompt_cache_options: { mode: "explicit" } });
  t.mock.timers.tick(prepareAt);
  assert.equal(host.requests.length, 0);
});

test("only boolean true enables idle compaction", async (t) => {
  const on = await largeSession(true);
  await on.status();
  assert.match(on.notices[0] ?? "", /idle compaction on/);
  const disabled = [await largeSession(), await largeSession(false), await largeSession("true")];
  t.mock.timers.tick(prepareAt);
  assert.equal(on.requests.length, 1);
  for (const host of disabled) {
    await host.status();
    assert.match(host.notices[0] ?? "", /idle compaction off/);
    assert.equal(host.requests.length, 0);
  }
  await on.emit("session_shutdown");
});

test("shutdown cancels scheduled idle work", async (t) => {
  const host = await largeSession(true);
  await host.emit("session_shutdown");
  t.mock.timers.tick(hour);
  assert.equal(host.requests.length, 0);
});

test("idle preparation runs at 90% and applies only on the next cold prompt", async (t) => {
  const host = await largeSession(true);
  t.mock.timers.tick(prepareAt - 1);
  assert.equal(host.requests.length, 0);
  t.mock.timers.tick(1);
  assert.equal(host.requests.length, 1);
  const summary = "## Goal\nCold resume";
  await host.reply(summary);
  t.mock.timers.tick(hour - prepareAt);
  assert.equal(host.calls.length, 0);
  await resume(host, summary);
  await host.emit("input", { text: "Again" });
  assert.equal(host.calls.length, 1);
});

test("early return cancels idle-only preparation without calling compact", async (t) => {
  const host = await largeSession(true);
  t.mock.timers.tick(prepareAt);
  await host.emit("input", { text: "Already back" });
  assert.ok(host.requests[0]?.signal.aborted);
  assert.equal(host.calls.length, 0);
});

test("a cold return never waits for a late idle timer or triggers a paid fallback", async (t) => {
  const host = await largeSession(true);
  t.mock.timers.tick(prepareAt);
  assert.equal(host.requests.length, 1);
  // Simulate sleep while the idle preparation is still pending.
  t.mock.timers.setTime(Date.now() + hour - prepareAt + 1);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.calls.length, 0);
  assert.ok(host.requests[0]?.signal.aborted);
});

test("idle resume rechecks background work before applying a ready summary", async (t) => {
  const host = await largeSession(true);
  t.mock.timers.tick(prepareAt);
  await host.reply("## Goal\nDo not apply");
  host.branch.push({
    type: "custom",
    id: "active",
    parentId: "anchor",
    timestamp,
    customType: "subagents-record",
    data: { id: "sub", sessionId: "test", status: "running" },
  });
  t.mock.timers.tick(hour - prepareAt);
  await host.emit("input", { text: "Continue" });
  assert.equal(host.calls.length, 0);
  assert.ok(host.requests[0]?.signal.aborted);
});

test("an idle return reuses an existing warm checkpoint without starting another request", async (t) => {
  const host = await largeSession(true, true);
  const summary = "## Goal\nReuse";
  await host.reply(summary);
  t.mock.timers.tick(hour);
  await resume(host, summary);
});
