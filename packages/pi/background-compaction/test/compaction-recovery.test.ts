import { setImmediate } from "node:timers/promises";

import { afterEach, expect, it, vi } from "vitest";

import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("a stale in-flight summary cannot overwrite its replacement", async () => {
  const host = compactionHost();
  host.branch.push(
    assistant("first", "b", 1000),
    user("middle", "first"),
    assistant("anchor", "middle", 5500),
  );
  host.usage.tokens = 5600;
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  host.usage.tokens = 9700;
  host.branch.push(user("more", "anchor"), assistant("later", "more", 9600));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(2);
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  await host.reply("## Goal\nNew snapshot", 1);
  await host.reply("## Goal\nStale snapshot", 0);
  const result = await host.compact();
  expect(result?.compaction?.firstKeptEntryId).toBe("later");
  expect(result?.compaction?.summary).toBe("## Goal\nNew snapshot");
});

it("malformed text gets one immediate format reminder while Pi waits for the same snapshot", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  const waiting = host.compact();
  await host.reply("I continued the task instead of summarizing.");
  expect(host.requests).toHaveLength(2);
  expect(host.requests[0]?.prompt ?? "").not.toMatch(/exact Markdown headings/i);
  expect(host.requests[1]?.prompt ?? "").toMatch(/exact Markdown headings/i);
  await host.reply("## Goal\nCorrected summary");
  expect((await waiting)?.compaction?.summary).toBe("## Goal\nCorrected summary");
  expect(host.requests).toHaveLength(2);
  expect(host.notices).toStrictEqual([]);
});

it("two malformed replies exhaust a snapshot and two failed snapshots exhaust the cycle", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  await host.reply("Invalid first summary");
  await host.reply("Still invalid");
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(2);

  host.branch.push(user("c", "b"));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(3);
  await host.reply("Invalid second summary");
  await host.reply("Still invalid");
  host.branch.push(user("d", "c"));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(4);
  expect(await host.compact()).toBeUndefined();
  expect(host.notices).toStrictEqual([]);
});

it("slow generation survives two minutes and only records the actual foreground wait", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 0 });
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  vi.advanceTimersByTime(125000);
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/Preparing for 125s/);
  const waiting = host.compact();
  vi.advanceTimersByTime(3000);
  expect(host.requests[0]?.signal.aborted).toBe(false);
  await host.command.run();
  expect(host.notices.at(-1)).toMatch(
    /compaction: waiting .*\nRequest: standalone · no captured request\nPreparing for 128s · foreground wait: 3s/,
  );
  await host.reply("## Goal\nSlow but valid");
  const result = await waiting;
  if (!result?.compaction) expect.fail("Missing result.compaction");
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/Preparation: 128.0s · foreground wait: 3000ms/);
});

it("Pi retries transient stream errors within one snapshot using configured provider options", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = compactionHost({
    retry: {
      enabled: true,
      maxRetries: 1,
      baseDelayMs: 100,
      provider: { maxRetries: 3, timeoutMs: 450000 },
    },
  });
  expect(host.turn()).toBeUndefined();
  expect(host.requests[0]?.maxRetries).toBe(3);
  expect(host.requests[0]?.timeoutMs).toBe(450000);
  host.requests[0]!.fail("terminated");
  await setImmediate();
  vi.advanceTimersByTime(5000);
  await setImmediate();
  expect(host.requests).toHaveLength(2);
  await host.reply("## Goal\nRecovered");
  expect((await host.compact())?.compaction).toBeTruthy();
});

it("a transient error during correction does not reset the format retry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = compactionHost({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } });
  expect(host.turn()).toBeUndefined();
  await host.reply("Malformed");
  host.requests[1]!.fail("terminated");
  await setImmediate();
  vi.advanceTimersByTime(5000);
  await setImmediate();
  expect(host.requests[2]!.prompt).toMatch(/exact Markdown headings/);
  await host.reply("Still malformed");
  expect(host.requests).toHaveLength(3);
  expect(await host.compact()).toBeUndefined();
});

it("Pi respects disabled session and provider retries", async () => {
  const host = compactionHost({ retry: { enabled: false, provider: { maxRetries: 0 } } });
  expect(host.turn()).toBeUndefined();
  expect(host.requests[0]?.maxRetries).toBe(0);
  host.requests[0]!.fail("terminated");
  expect(await host.compact()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
});

function recoverableHost() {
  const host = compactionHost();
  // Leave enough history to remove 15% of the entire request, including Pi's instructions.
  host.branch[0] = user("a", null, "a".repeat(2400));
  host.branch.push(user("c", "b"));
  return host;
}

it("format correction after overflow stays reduced and keeps the original cut", async () => {
  const host = recoverableHost();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  const waiting = host.compact();
  host.requests[0]?.reject(new Error("413 Request Entity Too Large"));
  await setImmediate();
  expect(host.requests).toHaveLength(2);
  await host.reply("wrong format");
  expect(host.requests).toHaveLength(3);
  for (const request of host.requests.slice(1)) {
    expect(request.prompt).toMatch(/Older exchanges omitted.*bbbb/);
    expect(request.prompt).not.toMatch(/aaaa|cccc/);
  }
  expect(host.requests[2]?.prompt ?? "").toMatch(/exact Markdown headings/);
  await host.reply("## Goal\nRecovered");
  const result = await waiting;
  expect(result?.compaction?.firstKeptEntryId).toBe("c");
  expect(result?.compaction?.summary).toBe("## Goal\nRecovered");
});

it.each([
  "prompt exceeds max length",
  "context window exceeds limit",
  "exceeded model token limit",
])("reduces an explicit provider overflow: %s", async (error) => {
  const host = recoverableHost();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  host.requests[0]!.fail(error);
  await setImmediate();
  expect(host.requests[1]!.prompt).toMatch(/Older exchanges omitted/);
  await host.reply("## Goal\nRecovered");
  expect((await host.compact())?.compaction).toBeTruthy();
  expect(host.requests).toHaveLength(2);
});

function longHistory() {
  const host = compactionHost({ contextWindow: 50000, reserves: { reserveTokens: 40000 } });
  host.branch[0] = user("a", null, "obsolete");
  const output = assistant("tool", "b", 0);
  output.message.content = [{ type: "text", text: "start" + "x".repeat(24000) + "diagnosis" }];
  host.branch.push(output, user("kept", "tool"));
  return host;
}

it("four progressively smaller requests use the first rejected input as their baseline", async () => {
  const host = longHistory();
  expect(host.turn()).toBeUndefined();
  const waiting = host.compact();
  const original = host.requests[0]!.prompt.length;
  for (const [index, fraction] of [0.85, 0.7, 0.5, 0.35].entries()) {
    host.requests[index]!.fail("context_length_exceeded");
    await setImmediate();
    const next = host.requests[index + 1]!.prompt;
    expect(Math.abs(next.length / original - fraction)).toBeLessThan(0.02);
    expect(next).toMatch(/bbbb.*start.*message shortened.*diagnosis/);
  }
  host.requests[4]!.fail("prompt is too long");
  expect(await waiting).toBeUndefined();
  expect(host.requests).toHaveLength(5);
});

it("recovery skips repeated cuts and stops at the first successful smaller input", async () => {
  const host = compactionHost({ contextWindow: 50000, reserves: { reserveTokens: 40000 } });
  // 85% and 70% both drop just the first exchange. Only 50% drops the second.
  host.branch.splice(
    0,
    2,
    user("a", null, "a".repeat(7500)),
    user("b", "a", "b".repeat(6000)),
    user("c", "b", "c".repeat(4500)),
    user("tail", "c"),
  );
  expect(host.turn()).toBeUndefined();
  const waiting = host.compact();
  host.requests[0]!.fail("context_length_exceeded");
  await setImmediate();
  expect(host.requests[1]!.prompt).toMatch(/bbbb.*cccc/);
  expect(host.requests[1]!.prompt).not.toMatch(/aaaa/);
  host.requests[1]!.fail("context_length_exceeded");
  await setImmediate();
  expect(host.requests[2]!.prompt).not.toMatch(/bbbb/);
  expect(host.requests[2]!.prompt).toMatch(/cccc/);
  await host.reply("## Goal\nRecovered at half size");
  expect((await waiting)?.compaction?.firstKeptEntryId).toBe("tail");
  expect(host.requests).toHaveLength(3);
});

it("a transient failure on a smaller request does not trigger further shrinking", async () => {
  const host = longHistory();
  expect(host.turn()).toBeUndefined();
  const waiting = host.compact();
  host.requests[0]!.fail("prompt is too long");
  await setImmediate();
  host.requests[1]!.reject(new Error("provider unavailable"));
  expect(await waiting).toBeUndefined();
  expect(host.requests).toHaveLength(2);
});

it("a second native overflow stops if further cuts would repeat the same exchange", async () => {
  const host = recoverableHost();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  const waiting = host.compact();
  host.requests[0]?.reject(new Error("prompt is too long"));
  await setImmediate();
  expect(host.requests).toHaveLength(2);
  host.requests[1]?.reject(new Error("prompt is too long"));
  expect(await waiting).toBeUndefined();
  expect(host.requests).toHaveLength(2);
});

it("foreground timeout releases Pi even if a retry ignores cancellation", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 0 });
  const host = recoverableHost();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  vi.advanceTimersByTime(180_000);
  const waiting = host.compact();
  vi.advanceTimersByTime(119_999);
  host.requests[0]!.reject(new Error("prompt is too long"));
  await setImmediate();
  expect(host.requests[1]!.signal.aborted).toBe(false);

  vi.advanceTimersByTime(1);
  expect(await waiting).toBeUndefined();
  expect(host.requests[1]!.signal.aborted).toBeTruthy();
  await host.reply("## Goal\nToo late");
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/1\/2.*foreground timeout/);
  expect(host.notices.at(-1)!).toMatch(/Preparation: 300.0s · foreground wait: 120000ms/);
  expect(await host.compact()).toBeUndefined();
});

it("shutdown releases the waiting turn even when size recovery ignores cancellation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = recoverableHost();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  const waiting = host.compact();
  vi.advanceTimersByTime(119000);
  host.requests[0]?.reject(new Error("Your input exceeds the context window of this model"));
  await setImmediate();
  expect(host.requests).toHaveLength(2);
  expect(host.requests[1]?.signal.aborted).toBe(false);
  vi.advanceTimersByTime(500);
  await host.emit("session_shutdown");
  expect(await waiting).toBeUndefined();
  expect(host.requests[1]?.signal.aborted).toBeTruthy();
  await host.reply("malformed late reply");
  expect(host.requests).toHaveLength(2);
});

it("provider errors fall back without a format retry or a new request every turn", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  host.requests[0]?.reject(new Error("provider unavailable"));
  expect(await host.compact()).toBeUndefined();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
});

it.each(["manual", "overflow", "growth", "edit", "branch", "model_select", "session_shutdown"])(
  "%s invalidates the checkpoint and leaves Pi in control",
  async (reason) => {
    const host = compactionHost();
    expect(host.turn()).toBeUndefined();
    if (reason === "edit")
      host.branch.push({
        type: "context_edit",
        ...sessionEntry("edit", "b"),
        targetId: "a",
        replacement: null,
      });
    if (reason === "branch") host.branch[1] = user("x", "a");
    if (reason === "model_select" || reason === "session_shutdown") await host.emit(reason);
    expect(
      await host.compact(
        reason === "manual" || reason === "overflow" ? reason : "threshold",
        reason === "growth" ? 13000 : 10100,
      ),
    ).toBeUndefined();
    expect(host.requests[0]?.signal.aborted).toBeTruthy();
    expect(host.notices).toStrictEqual([]);
  },
);
