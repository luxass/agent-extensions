import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

const hour = 3600000;
const prepareAt = 0.9 * hour;

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 1000 });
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
  expect(host.turn()).toBeUndefined();
  await host.emit("agent_settled");
  return host;
}

async function resume(host: Awaited<ReturnType<typeof largeSession>>, summary: string) {
  const input = host.emit("input", { text: "Continue" });
  const call = host.calls[0];
  if (!call?.customInstructions) expect.fail("Missing call.customInstructions");
  const result = await host.compact("manual", host.usage.tokens, call.customInstructions);
  if (!result?.compaction) expect.fail("Expected a compaction result");
  expect(result.compaction.summary).toBe(summary);
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  call.onComplete();
  await input;
  expect(host.statuses.at(-1) ?? "").toMatch(/applied/);
  expect(host.requests).toHaveLength(1);
  expect(host.notices).toStrictEqual([]);
}

it("an aborted settlement never schedules a paid idle request", async () => {
  const host = compactionHost({ idle: true, contextWindow: 500000, cacheSeconds: 3600 });
  host.usage.tokens = 220001;
  host.branch.push(assistant("anchor", "b", 220000));
  await host.emit("context_with_system", { messages: [] });
  await host.emit("agent_settled", { aborted: true });
  vi.advanceTimersByTime(hour);
  expect(host.requests).toHaveLength(0);
});

it("request-specific retention overrides the model and resets on the next prompt", async () => {
  const host = await largeSession(true, false, { prompt_cache_options: { ttl: "30m" } });
  vi.advanceTimersByTime(prepareAt / 2);
  expect(host.requests).toHaveLength(1);
  await host.emit("input", { text: "early" });
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  await host.emit("context_with_system", { messages: [] });
  await host.emit("agent_settled");
  vi.advanceTimersByTime(prepareAt / 2);
  expect(host.requests).toHaveLength(1);
  vi.advanceTimersByTime(prepareAt / 2);
  expect(host.requests).toHaveLength(2);
  await host.emit("session_shutdown");
});

it("an explicit-only cache request does not arm an idle timer", async () => {
  const host = await largeSession(true, false, { prompt_cache_options: { mode: "explicit" } });
  vi.advanceTimersByTime(prepareAt);
  expect(host.requests).toHaveLength(0);
});

it("only boolean true enables idle compaction", async () => {
  const on = await largeSession(true);
  await on.command.run();
  expect(on.notices[0] ?? "").toMatch(/idle compaction on/);
  const disabled = [await largeSession(), await largeSession(false), await largeSession("true")];
  vi.advanceTimersByTime(prepareAt);
  expect(on.requests).toHaveLength(1);
  for (const host of disabled) {
    await host.command.run();
    expect(host.notices[0] ?? "").toMatch(/idle compaction off/);
    expect(host.requests).toHaveLength(0);
  }
  await on.emit("session_shutdown");
});

it("shutdown cancels scheduled idle work", async () => {
  const host = await largeSession(true);
  await host.emit("session_shutdown");
  vi.advanceTimersByTime(hour);
  expect(host.requests).toHaveLength(0);
});

it("idle preparation runs at 90% and applies only on the next cold prompt", async () => {
  const host = await largeSession(true);
  vi.advanceTimersByTime(prepareAt - 1);
  expect(host.requests).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(host.requests).toHaveLength(1);
  const summary = "## Goal\nCold resume";
  await host.reply(summary);
  vi.advanceTimersByTime(hour - prepareAt);
  expect(host.calls).toHaveLength(0);
  await resume(host, summary);
  await host.emit("input", { text: "Again" });
  expect(host.calls).toHaveLength(1);
});

it("early return cancels idle-only preparation without calling compact", async () => {
  const host = await largeSession(true);
  vi.advanceTimersByTime(prepareAt);
  await host.emit("input", { text: "Already back" });
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  expect(host.calls).toHaveLength(0);
});

it("a cold return never waits for a late idle timer or triggers a paid fallback", async () => {
  const host = await largeSession(true);
  vi.advanceTimersByTime(prepareAt);
  expect(host.requests).toHaveLength(1);
  // Simulate sleep while the idle preparation is still pending.
  vi.setSystemTime(Date.now() + hour - prepareAt + 1);
  await host.emit("input", { text: "Continue" });
  expect(host.calls).toHaveLength(0);
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
});

it("idle resume rechecks background work before applying a ready summary", async () => {
  const host = await largeSession(true);
  vi.advanceTimersByTime(prepareAt);
  await host.reply("## Goal\nDo not apply");
  host.branch.push({
    type: "custom",
    ...sessionEntry("active", "anchor"),
    customType: "subagents-record",
    data: { id: "sub", sessionId: "test", status: "running" },
  });
  vi.advanceTimersByTime(hour - prepareAt);
  await host.emit("input", { text: "Continue" });
  expect(host.calls).toHaveLength(0);
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
});

it("an idle return reuses an existing warm checkpoint without starting another request", async () => {
  const host = await largeSession(true, true);
  const summary = "## Goal\nReuse";
  await host.reply(summary);
  vi.advanceTimersByTime(hour);
  await resume(host, summary);
});
