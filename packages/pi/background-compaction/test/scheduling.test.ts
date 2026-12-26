import { afterEach, expect, it, vi } from "vitest";

import { firstPromptTokens, preparationStart } from "../src/scheduling.ts";
import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("preparation starts halfway through the remaining cycle, at most 60k early", () => {
  expect(preparationStart(160000, 10000)).toBe(100000);
  expect(preparationStart(160000, 80000)).toBe(120000);
  expect(preparationStart(1000000)).toBe(940000);
  expect(preparationStart(10001)).toBe(5001);
});

it("the first measured prompt after compaction includes cache reads and writes", () => {
  const first = assistant("first", "empty", 1000);
  first.message.usage.cacheRead = 2000;
  first.message.usage.cacheWrite = 300;
  const branch = [
    user("a", null),
    assistant("old", "a", 5000),
    {
      type: "compaction" as const,
      ...sessionEntry("saved", "old"),
      summary: "earlier",
      tokensBefore: 5001,
      firstKeptEntryId: "old",
      fromHook: true,
    },
    assistant("empty", "saved", 0),
    first,
    assistant("later", "first", 7000),
  ];
  expect(firstPromptTokens(branch, "test/test")).toBe(3300);
  expect(firstPromptTokens(branch, "test/other")).toBe(0);
});

it("plain status reports the effective schedule without starting preparation", async () => {
  for (const [contextWindow, reserves, prepare, apply] of [
    [500000, {}, 365000, 425000],
    [500000, { reserveTokens: 16384 }, 423616, 483616],
    [500000, { reserveTokens: 0 }, 440000, 500000],
    [
      500000,
      { reserveTokens: 20000, modelOverrides: { "test/test": { reserveTokens: 50000 } } },
      390000,
      450000,
    ],
    [64000, {}, 23808, 47616],
  ] as const) {
    const host = compactionHost({ contextWindow, reserves });
    expect(host.command.name).toBe("background-compaction");
    await host.command.run();
    expect(host.notices).toHaveLength(1);
    expect(host.notices[0]).toContain(`prepare ${prepare} · apply ${apply}`);
    expect(host.requests).toHaveLength(0);
  }
});

it("waits half the remaining cycle and retains the measured response, not Pi's original tail", async () => {
  const host = compactionHost({ keepRecentTokens: 20000 });
  host.branch.push(assistant("first", "b", 7400));
  host.usage.tokens = 8699;
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(0);
  host.usage.tokens = 8700;
  host.branch.push(user("q", "first"), assistant("second", "q", 8699));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  await host.reply("## Goal\nMerged history");
  const result = await host.compact();
  expect(result?.compaction?.firstKeptEntryId).toBe("second");
});

it("disabled automatic compaction sends no requests", () => {
  const host = compactionHost({ enabled: false });
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(0);
});

it("the cache safety margin skips a stale request until a fresh response", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 1000 });
  const host = compactionHost({ cacheSeconds: 90 });
  await host.emit("context_with_system", { messages: [] });
  vi.advanceTimersByTime(61000);
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(0);
  await host.emit("context_with_system", { messages: [] });
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  await host.emit("session_shutdown");
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
});
