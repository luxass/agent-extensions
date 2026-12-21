import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSessionContext } from "@earendil-works/pi-coding-agent";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

test("a persisted turn draft replaces only the prefix and keeps the measured reply and later messages", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  host.branch.push(assistant("seed", "b", 5000));
  host.usage.tokens = 364999;
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 0);

  host.branch.push(user("more", "seed"), assistant("anchor", "more", 364999));
  host.usage.tokens = 365000;
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  assert.match(host.statuses.at(-1) ?? "", /preparing/);
  const summary = "## Goal\nKeep this";
  await host.reply(summary);
  assert.match(host.statuses.at(-1) ?? "", /ready/);

  host.branch.push(user("later", "anchor"), assistant("last", "later", 424998));
  host.usage.tokens = 424999;
  host.nonBlockingTurn();
  host.usage.tokens = 425000;
  const draft = (await host.turn())?.entries?.[0];
  assert.ok(draft?.type === "compaction");
  assert.equal(draft.summary, summary);
  assert.equal(draft.firstKeptEntryId, "anchor");
  assert.equal(host.requests.length, 1);
  assert.doesNotMatch(host.statuses.join(" "), /applied/);

  host.branch.push({
    ...draft,
    firstKeptEntryId: draft.firstKeptEntryId,
    id: "saved",
    parentId: "last",
    timestamp,
    tokensBefore: host.usage.tokens,
    fromHook: true,
  });
  await host.emit("agent_end");
  const { messages } = buildSessionContext(host.branch);
  assert.deepEqual(
    messages.map((message) => (message.role === "user" ? message.content : message.role)),
    ["compactionSummary", "assistant", "later".repeat(100), "assistant"],
  );
  assert.partialDeepStrictEqual(messages[0], { summary });
  assert.match(host.statuses.at(-1) ?? "", /applied/);
  await host.emit("before_agent_start");
  assert.equal(host.statuses.at(-1), undefined);
  assert.deepEqual(host.notices, []);
});

test("a jump past the early ceiling can prepare and apply on one turn but a missing write gets no receipt", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  host.usage.tokens = 430000;
  host.branch.push(assistant("anchor", "b", 429900));
  const waiting = host.turn();
  assert.match(host.statuses.at(-1) ?? "", /waiting/);
  await host.reply("## Goal\nLarge jump");
  assert.partialDeepStrictEqual(await waiting, {
    entries: [{ type: "compaction", firstKeptEntryId: "anchor", tokensBefore: 430000 }],
  });
  await host.emit("agent_end");
  assert.doesNotMatch(host.statuses.join(" "), /applied/);
  assert.deepEqual(host.notices, []);
});

test("Pi's threshold waits for the single in-flight request and confirms it via session_compact", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  host.nonBlockingTurn();
  host.branch.push(user("c", "b"));
  const waiting = host.compact();
  assert.match(host.statuses.at(-1) ?? "", /waiting/);
  await host.reply("## Goal\nSummary of A");
  const result = (await waiting)?.compaction;
  assert.ok(result);
  assert.equal(host.requests.length, 1);
  assert.equal(result.tokensBefore, 10100);
  assert.equal(result.firstKeptEntryId, "b");
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result });
  assert.match(host.statuses.at(-1) ?? "", /applied/);
  assert.deepEqual(host.notices, []);
});

test("a truncated reply at the early threshold leaves recovery to Pi, not a held checkpoint", async () => {
  const host = compactionHost({ contextWindow: 272000, reserves: {} });
  host.usage.tokens = 180000;
  host.nonBlockingTurn();
  await host.reply("## Goal\nBefore truncation");
  host.usage.tokens = 232000;
  const truncated = assistant("cut", "b", 231500);
  assert.ok(truncated.type === "message" && truncated.message.role === "assistant");
  truncated.message.stopReason = "length";
  host.branch.push(truncated);
  assert.equal(await host.emit("turn_end", { entries: [], message: truncated.message }), undefined);
  assert.equal(await host.compact("threshold", 232000), undefined);
  assert.equal(host.requests.length, 1);
  host.branch.push(
    {
      type: "context_edit",
      id: "omit",
      parentId: "cut",
      targetId: "cut",
      replacement: null,
      timestamp,
    },
    assistant("retry", "omit", 231999),
  );
  const pending = host.turn();
  assert.equal(host.requests.length, 2);
  await host.reply("## Goal\nRecovered");
  const draft = (await pending)?.entries?.[0];
  assert.ok(draft?.type === "compaction");
  assert.equal(draft.firstKeptEntryId, "retry");
});

test("status distinguishes foreground waiting from background preparation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const host = compactionHost();
  host.nonBlockingTurn();
  t.mock.timers.tick(10000);
  const pending = host.compact();
  t.mock.timers.tick(3000);
  await host.status();
  assert.match(
    host.notices.at(-1)!,
    /compaction: waiting .*\nRequest: standalone · no captured request\nPreparing for 13s · foreground wait: 3s/,
  );
  await host.reply("## Goal\nFinished");
  assert.ok((await pending)?.compaction);
});

test("status retains the request route after applying a checkpoint and clears it on reset", async () => {
  const host = compactionHost();
  await host.emit("context_with_system", { messages: [] });
  await host.emit("before_provider_request", {
    payload: { prompt_cache_options: { mode: "explicit" } },
  });
  host.nonBlockingTurn();
  await host.reply("## Goal\nWork");
  await host.status();
  assert.match(host.notices.at(-1)!, /Request: standalone · cache disabled/);
  const compactionEntry = (await host.compact())?.compaction;
  assert.ok(compactionEntry);
  await host.emit("session_compact", { fromExtension: true, compactionEntry });
  await host.status();
  assert.match(host.notices.at(-1)!, /Request: standalone · cache disabled/);
  await host.emit("session_start");
  await host.status();
  assert.doesNotMatch(host.notices.at(-1)!, /Request:/);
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
    { enabled: true, reserveTokens: 1000, keepRecentTokens: 5 },
    8000,
  );
  assert.equal(prepared?.previousSummary, "earlier");
  assert.equal(prepared?.firstKeptEntryId, "d");
  assert.equal(prepared?.messagesToSummarize.length, 1);
  assert.ok(prepared?.fileOps.edited.has("index.ts"));
});
