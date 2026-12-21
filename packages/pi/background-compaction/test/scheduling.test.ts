import assert from "node:assert/strict";
import { test } from "node:test";

import { firstPromptTokens, preparationStart } from "../src/scheduling.ts";
import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

test("preparation starts halfway through the remaining cycle, at most 60k early", () => {
  assert.equal(preparationStart(160000, 10000), 100000);
  assert.equal(preparationStart(160000, 80000), 120000);
  assert.equal(preparationStart(160000, 130000), 145000);
  assert.equal(preparationStart(1000000), 940000);
  assert.equal(preparationStart(10001), 5001);
});

test("the first measured prompt after compaction includes cache reads and writes", () => {
  const first = assistant("first", "empty", 1000);
  assert.ok(first.type === "message" && first.message.role === "assistant");
  first.message.usage.cacheRead = 2000;
  first.message.usage.cacheWrite = 300;
  const branch = [
    user("a", null),
    assistant("old", "a", 5000),
    {
      type: "compaction" as const,
      id: "saved",
      parentId: "old",
      timestamp,
      summary: "earlier",
      tokensBefore: 5001,
      firstKeptEntryId: "old",
      fromHook: true,
    },
    assistant("empty", "saved", 0),
    first,
    assistant("later", "first", 7000),
  ];
  assert.equal(firstPromptTokens(branch, "test/test"), 3300);
  assert.equal(firstPromptTokens(branch, "test/other"), 0);
});

test("plain status reports the effective schedule without starting preparation", async () => {
  for (const [contextWindow, reserves, apply] of [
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
    const host = compactionHost({ contextWindow, reserves });
    await host.status();
    assert.equal(host.notices.length, 1);
    assert.ok(host.notices[0]?.includes(`prepare ${preparationStart(apply)} · apply ${apply}`));
    assert.equal(host.requests.length, 0);
  }
});

test("waits half the remaining cycle and retains the measured response, not Pi's original tail", async () => {
  const host = compactionHost({ keepRecentTokens: 20000 });
  host.branch.push(assistant("first", "b", 7400));
  host.usage.tokens = 8699;
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 0);
  host.usage.tokens = 8700;
  host.branch.push(user("q", "first"), assistant("second", "q", 8699));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  await host.reply("## Goal\nMerged history");
  const result = await host.compact();
  assert.equal(result?.compaction?.firstKeptEntryId, "second");
});

test("disabled automatic compaction sends no requests", () => {
  const host = compactionHost({ enabled: false });
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 0);
});

test("the cache safety margin skips a stale request until a fresh response", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const host = compactionHost({ cacheSeconds: 90 });
  await host.emit("context_with_system", { messages: [] });
  t.mock.timers.tick(61000);
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 0);
  await host.emit("context_with_system", { messages: [] });
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  await host.emit("session_shutdown");
});
