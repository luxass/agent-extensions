import { buildSessionContext } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

it("a persisted turn draft replaces only the prefix and keeps the measured reply and later messages", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  host.branch.push(
    assistant("seed", "b", 5000),
    user("work", "seed"),
    assistant("near", "work", 364998),
  );
  host.usage.tokens = 364999;
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(0);

  host.branch.push(user("more", "near"), assistant("anchor", "more", 364999));
  host.usage.tokens = 365000;
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  expect(host.statuses.at(-1) ?? "").toMatch(/preparing/);
  const summary = "## Goal\nKeep this";
  await host.reply(summary);
  expect(host.statuses.at(-1) ?? "").toMatch(/ready/);

  host.branch.push(user("later", "anchor"), assistant("last", "later", 424998));
  host.usage.tokens = 424999;
  expect(host.turn()).toBeUndefined();
  host.usage.tokens = 425000;
  const draft = (await host.turn())?.entries?.[0];
  if (draft?.type !== "compaction") expect.fail("Expected compaction content");
  expect(draft.summary).toBe(summary);
  expect(draft.firstKeptEntryId).toBe("anchor");
  expect(host.requests).toHaveLength(1);
  expect(host.statuses.join(" ")).not.toMatch(/applied/);

  host.branch.push({
    ...draft,
    firstKeptEntryId: draft.firstKeptEntryId!,
    ...sessionEntry("saved", "last"),
    tokensBefore: host.usage.tokens,
    fromHook: true,
  });
  await host.emit("agent_end");
  const { messages } = buildSessionContext(host.branch);
  expect(
    messages.map((message) => (message.role === "user" ? message.content : message.role)),
  ).toStrictEqual(["compactionSummary", "assistant", "later".repeat(100), "assistant"]);
  expect(messages[0]).toMatchObject({ summary });
  expect(host.statuses.at(-1) ?? "").toMatch(/applied/);
  await host.emit("before_agent_start");
  expect(host.statuses.at(-1)).toBeUndefined();
  expect(host.notices).toStrictEqual([]);
});

it("a jump past the early ceiling can prepare and apply on one turn but a missing write gets no receipt", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  host.usage.tokens = 430000;
  host.branch.push(assistant("anchor", "b", 429900));
  const waiting = host.turn();
  expect(host.statuses.at(-1) ?? "").toMatch(/waiting/);
  await host.reply("## Goal\nLarge jump");
  expect(await waiting).toMatchObject({
    entries: [{ type: "compaction", firstKeptEntryId: "anchor", tokensBefore: 430000 }],
  });
  await host.emit("agent_end");
  expect(host.statuses.join(" ")).not.toMatch(/applied/);
  expect(host.notices).toStrictEqual([]);
});

it("Pi's threshold waits for the single in-flight request and confirms it via session_compact", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  expect(host.turn()).toBeUndefined();
  host.branch.push(user("c", "b"));
  const waiting = host.compact();
  expect(host.statuses.at(-1) ?? "").toMatch(/waiting/);
  await host.reply("## Goal\nSummary of A");
  const result = (await waiting)?.compaction;
  if (!result) expect.fail("Missing result");
  expect(host.requests).toHaveLength(1);
  expect(result.tokensBefore).toBe(10100);
  expect(result.firstKeptEntryId).toBe("b");
  await host.emit("session_compact", { fromExtension: true, compactionEntry: result });
  expect(host.statuses.at(-1) ?? "").toMatch(/applied/);
  expect(host.notices).toStrictEqual([]);
});

it("a truncated reply at the early threshold leaves recovery to Pi, not a held checkpoint", async () => {
  const host = compactionHost({ contextWindow: 272000, reserves: {} });
  host.usage.tokens = 180000;
  expect(host.turn()).toBeUndefined();
  await host.reply("## Goal\nBefore truncation");
  host.usage.tokens = 232000;
  const truncated = assistant("cut", "b", 231500);
  truncated.message.stopReason = "length";
  host.branch.push(truncated);
  expect(await host.emit("turn_end", { entries: [], message: truncated.message })).toBeUndefined();
  expect(await host.compact("threshold", 232000)).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  host.branch.push(
    {
      type: "context_edit",
      ...sessionEntry("omit", "cut"),
      targetId: "cut",
      replacement: null,
    },
    assistant("retry", "omit", 231999),
  );
  const pending = host.turn();
  expect(host.requests).toHaveLength(2);
  await host.reply("## Goal\nRecovered");
  const draft = (await pending)?.entries?.[0];
  expect(draft).toMatchObject({ type: "compaction", firstKeptEntryId: "retry" });
});

it("status retains the request route after applying a checkpoint and clears it on reset", async () => {
  const host = compactionHost();
  await host.emit("context_with_system", { messages: [] });
  await host.emit("before_provider_request", {
    payload: { prompt_cache_options: { mode: "explicit" } },
  });
  expect(host.turn()).toBeUndefined();
  await host.reply("## Goal\nWork");
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/Request: standalone · cache disabled/);
  const compactionEntry = (await host.compact())?.compaction;
  if (!compactionEntry) expect.fail("Missing compactionEntry");
  await host.emit("session_compact", { fromExtension: true, compactionEntry });
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/Request: standalone · cache disabled/);
  await host.emit("session_start");
  await host.command.run();
  expect(host.notices.at(-1)!).not.toMatch(/Request:/);
});

it("another checkpoint carries the previous summary and file lists forward", () => {
  const retained = user("b", "a");
  const prepared = prepareCheckpoint(
    [
      user("a", null),
      retained,
      {
        type: "compaction",
        ...sessionEntry("c", "b"),
        summary: "earlier",
        tokensBefore: 10000,
        firstKeptEntryId: "b",
        fromHook: true,
        details: { readFiles: ["README.md"], modifiedFiles: ["index.ts"] },
      },
      user("d", "c"),
    ],
    { enabled: true, reserveTokens: 1000, keepRecentTokens: 5 },
    8000,
  );
  expect(prepared?.previousSummary).toBe("earlier");
  expect(prepared?.firstKeptEntryId).toBe("d");
  expect(prepared?.messagesToSummarize).toStrictEqual([retained.message]);
  expect(prepared?.fileOps.read.has("README.md")).toBeTruthy();
  expect(prepared?.fileOps.edited.has("index.ts")).toBeTruthy();
});
