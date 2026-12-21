import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

test("a stale in-flight summary cannot overwrite its replacement", async () => {
  const host = compactionHost();
  host.branch.push(
    assistant("first", "b", 1000),
    user("middle", "first"),
    assistant("anchor", "middle", 5500),
  );
  host.usage.tokens = 5600;
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  host.usage.tokens = 9700;
  host.branch.push(user("more", "anchor"), assistant("later", "more", 9600));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 2);
  assert.ok(host.requests[0]?.signal.aborted);
  await host.reply("## Goal\nNew snapshot", 1);
  await host.reply("## Goal\nStale snapshot", 0);
  const result = await host.compact();
  assert.equal(result?.compaction?.firstKeptEntryId, "later");
  assert.equal(result?.compaction?.summary, "## Goal\nNew snapshot");
});

test("malformed text gets one immediate format reminder while Pi waits for the same snapshot", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  const waiting = host.compact();
  await host.reply("I continued the task instead of summarizing.");
  assert.equal(host.requests.length, 2);
  assert.doesNotMatch(host.requests[0]?.prompt ?? "", /exact Markdown headings/i);
  assert.match(host.requests[1]?.prompt ?? "", /exact Markdown headings/i);
  await host.reply("## Goal\nCorrected summary");
  assert.equal((await waiting)?.compaction?.summary, "## Goal\nCorrected summary");
  assert.equal(host.requests.length, 2);
  assert.deepEqual(host.notices, []);
});

test("two malformed replies exhaust a snapshot and two failed snapshots exhaust the cycle", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  await host.reply("Invalid first summary");
  await host.reply("Still invalid");
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 2);

  host.branch.push(user("c", "b"));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 3);
  await host.reply("Invalid second summary");
  await host.reply("Still invalid");
  host.branch.push(user("d", "c"));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 4);
  assert.equal(await host.compact(), undefined);
  assert.deepEqual(host.notices, []);
});

test("slow generation survives two minutes and only records the actual foreground wait", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const host = compactionHost();
  host.nonBlockingTurn();
  t.mock.timers.tick(125000);
  await host.status();
  assert.match(host.notices.at(-1)!, /Preparing for 125s/);
  const waiting = host.compact();
  t.mock.timers.tick(3000);
  assert.equal(host.requests[0]?.signal.aborted, false);
  await host.reply("## Goal\nSlow but valid");
  const result = await waiting;
  assert.ok(result?.compaction);
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result.compaction });
  await host.status();
  assert.match(host.notices.at(-1)!, /Preparation: 128.0s · foreground wait: 3000ms/);
});

test("Pi retries transient stream errors within one snapshot using configured provider options", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = compactionHost({
    retry: {
      enabled: true,
      maxRetries: 1,
      baseDelayMs: 100,
      provider: { maxRetries: 3, timeoutMs: 450000 },
    },
  });
  host.nonBlockingTurn();
  assert.equal(host.requests[0]?.maxRetries, 3);
  assert.equal(host.requests[0]?.timeoutMs, 450000);
  host.requests[0].fail("terminated");
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(host.requests.length, 2);
  await host.reply("## Goal\nRecovered");
  assert.ok((await host.compact())?.compaction);
});

test("a transient error during correction does not reset the format retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = compactionHost({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 } });
  host.nonBlockingTurn();
  await host.reply("Malformed");
  host.requests[1]!.fail("terminated");
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.match(host.requests[2]!.prompt, /exact Markdown headings/);
  await host.reply("Still malformed");
  assert.equal(host.requests.length, 3);
  assert.equal(await host.compact(), undefined);
});

test("Pi respects disabled session and provider retries", async () => {
  const host = compactionHost({ retry: { enabled: false, provider: { maxRetries: 0 } } });
  host.nonBlockingTurn();
  assert.equal(host.requests[0]?.maxRetries, 0);
  host.requests[0].fail("terminated");
  assert.equal(await host.compact(), undefined);
  assert.equal(host.requests.length, 1);
});

function recoverableHost() {
  const host = compactionHost();
  // Leave enough history to remove 15% of the entire request, including Pi's instructions.
  const first = host.branch[0]!;
  assert.ok(first.type === "message" && first.message.role === "user");
  first.message.content = "a".repeat(2400);
  host.branch.push(user("c", "b"));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  return host;
}

test("format correction after overflow stays reduced and keeps the original cut", async () => {
  const host = recoverableHost();
  const waiting = host.compact();
  host.requests[0]?.reject(new Error("413 Request Entity Too Large"));
  await setImmediate();
  assert.equal(host.requests.length, 2);
  await host.reply("wrong format");
  assert.equal(host.requests.length, 3);
  for (const request of host.requests.slice(1)) {
    assert.match(request.prompt, /Older exchanges omitted.*bbbb/);
    assert.doesNotMatch(request.prompt, /aaaa|cccc/);
  }
  assert.match(host.requests[2]?.prompt ?? "", /exact Markdown headings/);
  await host.reply("## Goal\nRecovered");
  const result = await waiting;
  assert.equal(result?.compaction?.firstKeptEntryId, "c");
  assert.equal(result?.compaction?.summary, "## Goal\nRecovered");
});

for (const error of [
  "prompt exceeds max length",
  "context window exceeds limit",
  "exceeded model token limit",
]) {
  test(`reduces an explicit provider overflow: ${error}`, async () => {
    const host = recoverableHost();
    host.requests[0]!.fail(error);
    await setImmediate();
    assert.match(host.requests[1]!.prompt, /Older exchanges omitted/);
    await host.reply("## Goal\nRecovered");
    assert.ok((await host.compact())?.compaction);
    assert.equal(host.requests.length, 2);
  });
}

function longHistory() {
  const host = compactionHost({ contextWindow: 50000, reserves: { reserveTokens: 40000 } });
  const earlier = user("a", null);
  assert.ok(earlier.type === "message" && earlier.message.role === "user");
  earlier.message.content = "obsolete";
  host.branch[0] = earlier;
  const output = assistant("tool", "b", 0);
  assert.ok(output.type === "message" && output.message.role === "assistant");
  output.message.content = [{ type: "text", text: "start" + "x".repeat(24000) + "diagnosis" }];
  host.branch.push(output, user("kept", "tool"));
  host.nonBlockingTurn();
  return host;
}

test("four progressively smaller requests use the first rejected input as their baseline", async () => {
  const host = longHistory();
  const waiting = host.compact();
  const original = host.requests[0]!.prompt.length;
  for (const [index, fraction] of [0.85, 0.7, 0.5, 0.35].entries()) {
    host.requests[index]!.fail("context_length_exceeded");
    await setImmediate();
    const next = host.requests[index + 1]!.prompt;
    assert.ok(Math.abs(next.length / original - fraction) < 0.02);
    assert.match(next, /bbbb.*start.*message shortened.*diagnosis/);
  }
  host.requests[4]!.fail("prompt is too long");
  assert.equal(await waiting, undefined);
  assert.equal(host.requests.length, 5);
});

test("recovery skips repeated cuts and stops at the first successful smaller input", async () => {
  const host = compactionHost({ contextWindow: 50000, reserves: { reserveTokens: 40000 } });
  // 85% and 70% both drop just the first exchange. Only 50% drops the second.
  host.branch.splice(
    0,
    2,
    user("a".repeat(75), null),
    user("b".repeat(60), "a".repeat(75)),
    user("c".repeat(45), "b".repeat(60)),
    user("tail", "c".repeat(45)),
  );
  host.nonBlockingTurn();
  const waiting = host.compact();
  host.requests[0]!.fail("context_length_exceeded");
  await setImmediate();
  assert.match(host.requests[1]!.prompt, /bbbb.*cccc/);
  assert.doesNotMatch(host.requests[1]!.prompt, /aaaa/);
  host.requests[1]!.fail("context_length_exceeded");
  await setImmediate();
  assert.doesNotMatch(host.requests[2]!.prompt, /bbbb/);
  assert.match(host.requests[2]!.prompt, /cccc/);
  await host.reply("## Goal\nRecovered at half size");
  assert.equal((await waiting)?.compaction?.firstKeptEntryId, "tail");
  assert.equal(host.requests.length, 3);
});

test("a transient failure on a smaller request does not trigger further shrinking", async () => {
  const host = longHistory();
  const waiting = host.compact();
  host.requests[0]!.fail("prompt is too long");
  await setImmediate();
  host.requests[1]!.reject(new Error("provider unavailable"));
  assert.equal(await waiting, undefined);
  assert.equal(host.requests.length, 2);
});

test("a second native overflow stops if further cuts would repeat the same exchange", async () => {
  const host = recoverableHost();
  const waiting = host.compact();
  host.requests[0]?.reject(new Error("prompt is too long"));
  await setImmediate();
  assert.equal(host.requests.length, 2);
  host.requests[1]?.reject(new Error("prompt is too long"));
  assert.equal(await waiting, undefined);
  assert.equal(host.requests.length, 2);
});

test("foreground timeout releases Pi even if a retry ignores cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const host = recoverableHost();
  t.mock.timers.tick(180_000);
  const waiting = host.compact();
  t.mock.timers.tick(119_999);
  host.requests[0]!.reject(new Error("prompt is too long"));
  await setImmediate();
  assert.equal(host.requests[1]!.signal.aborted, false);

  t.mock.timers.tick(1);
  assert.equal(await waiting, undefined);
  assert.ok(host.requests[1]!.signal.aborted);
  await host.reply("## Goal\nToo late");
  await host.status();
  assert.match(host.notices.at(-1)!, /1\/2.*foreground timeout/);
  assert.match(host.notices.at(-1)!, /Preparation: 300.0s · foreground wait: 120000ms/);
  assert.equal(await host.compact(), undefined);
});

test("shutdown releases the waiting turn even when size recovery ignores cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = recoverableHost();
  const waiting = host.compact();
  t.mock.timers.tick(119000);
  host.requests[0]?.reject(new Error("Your input exceeds the context window of this model"));
  await setImmediate();
  assert.equal(host.requests.length, 2);
  assert.equal(host.requests[1]?.signal.aborted, false);
  t.mock.timers.tick(500);
  await host.emit("session_shutdown");
  assert.equal(await waiting, undefined);
  assert.ok(host.requests[1]?.signal.aborted);
  await host.reply("malformed late reply");
  assert.equal(host.requests.length, 2);
});

test("provider errors fall back without a format retry or a new request every turn", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  host.requests[0]?.reject(new Error("provider unavailable"));
  assert.equal(await host.compact(), undefined);
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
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
    const host = compactionHost();
    host.nonBlockingTurn();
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
    assert.ok(host.requests[0]?.signal.aborted);
    assert.deepEqual(host.notices, []);
  });
}
