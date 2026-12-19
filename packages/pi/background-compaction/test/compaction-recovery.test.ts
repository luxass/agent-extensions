import assert from "node:assert/strict";
import { test } from "node:test";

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

test("timeouts abort the stream and release a waiting compaction", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = compactionHost();
  host.nonBlockingTurn();
  const waiting = host.compact();
  t.mock.timers.tick(120000);
  assert.equal(await waiting, undefined);
  assert.ok(host.requests[0]?.signal.aborted);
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
