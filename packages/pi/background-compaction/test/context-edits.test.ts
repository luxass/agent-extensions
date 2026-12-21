import assert from "node:assert/strict";
import { test } from "node:test";

import type { ContextEditEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionContext } from "@earendil-works/pi-coding-agent";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { firstPromptTokens } from "../src/scheduling.ts";
import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

function edit(parentId: string, targetId: string, content: string | null): ContextEditEntry {
  return {
    type: "context_edit",
    id: "edit-" + parentId,
    parentId,
    timestamp,
    targetId,
    replacement: content === null ? null : { content },
  };
}

const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 5 };

test("a successful retry after a 503 starts a checkpoint without reviving the failed attempt", async () => {
  const host = compactionHost();
  const failed = assistant("failed", "b", 2000);
  assert.ok(failed.type === "message" && failed.message.role === "assistant");
  failed.message.stopReason = "error";
  failed.message.content = [{ type: "text", text: "503 unavailable" }];
  host.branch.push(
    assistant("seed", "b", 1000),
    { ...failed, parentId: "seed" },
    edit("failed", "failed", null),
  );
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 0);
  host.branch.push(assistant("retry", "edit-failed", 7900));
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 1);
  assert.doesNotMatch(host.requests[0]!.prompt, /503 unavailable/);
  await host.reply("## Goal\nKeep working");
  host.branch.push(user("new", "retry"));
  const result = (await host.compact())?.compaction;
  assert.ok(result);
  assert.equal(result.firstKeptEntryId, "retry");
  host.branch.push({
    ...result,
    type: "compaction",
    id: "saved",
    parentId: "new",
    timestamp,
    firstKeptEntryId: "retry",
  });
  const { messages } = buildSessionContext(host.branch);
  assert.deepEqual(
    messages.map((message) => message.role),
    ["compactionSummary", "assistant", "user"],
  );
  assert.doesNotMatch(JSON.stringify(messages), /503 unavailable/);
});

test("idle retention counts the replacement and keeps it visible across a saved cut", () => {
  const branch = [user("a", null), user("b", "a"), user("c", "b"), edit("c", "c", "x")];
  const prepared = prepareCheckpoint(branch, settings, 8000);
  assert.equal(prepared?.firstKeptEntryId, "b");
  assert.deepEqual(prepared.messagesToSummarize, buildSessionContext(branch.slice(0, 1)).messages);
  const { messages } = buildSessionContext([
    ...branch,
    {
      type: "compaction",
      id: "save",
      timestamp,
      parentId: "edit-c",
      summary: "## Goal\nA",
      tokensBefore: 8000,
      firstKeptEntryId: prepared.firstKeptEntryId,
    },
  ]);
  assert.partialDeepStrictEqual(messages.at(-1), { role: "user", content: "x" });
});

test("hidden tool calls contribute neither files nor prompt tokens; replacements use their latest content", () => {
  const call = assistant("tool", "a", 9000);
  assert.ok(call.type === "message" && call.message.role === "assistant");
  call.message.content = [
    { type: "toolCall", id: "read", name: "read", arguments: { path: "hidden.ts" } },
  ];
  const branch: SessionEntry[] = [
    user("a", null),
    call,
    edit("tool", "tool", null),
    edit("edit-tool", "a", "updated"),
    assistant("reply", "edit-edit-tool", 1234),
  ];
  const prepared = prepareCheckpoint(branch, settings, 1500, "reply");
  assert.ok(prepared);
  assert.equal(prepared.fileOps.read.size, 0);
  assert.equal(prepared.messagesToSummarize.length, 1);
  assert.partialDeepStrictEqual(prepared.messagesToSummarize[0], {
    role: "user",
    content: "updated",
  });
  assert.equal(firstPromptTokens(branch, "test/test"), 1234);
  assert.equal(prepareCheckpoint(branch, settings, 1500, "tool"), undefined);
});

test("a subsequent edit invalidates held work but the next response can prepare again", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  host.branch.push(edit("b", "a", "Revised instruction"));
  assert.equal(await host.compact(), undefined);
  assert.ok(host.requests[0]?.signal.aborted);
  host.branch.push(assistant("response", "edit-b", 7900));
  host.usage.tokens = 9100;
  host.nonBlockingTurn();
  assert.equal(host.requests.length, 2);
  assert.match(host.requests[1]!.prompt, /Revised instruction/);
  await host.reply("## Goal\nRevised", 1);
  assert.equal((await host.compact())?.compaction?.firstKeptEntryId, "response");
});
