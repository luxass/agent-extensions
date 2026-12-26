import type { ContextEditEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionContext } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { firstPromptTokens } from "../src/scheduling.ts";
import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

function edit(parentId: string, targetId: string, content: string | null): ContextEditEntry {
  return {
    type: "context_edit",
    ...sessionEntry("edit-" + parentId, parentId),
    targetId,
    replacement: content === null ? null : { content },
  };
}

const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 5 };

it("a successful retry after a 503 starts a checkpoint without reviving the failed attempt", async () => {
  const host = compactionHost();
  const failed = assistant("failed", "seed", 2000);
  failed.message.stopReason = "error";
  failed.message.content = [{ type: "text", text: "503 unavailable" }];
  host.branch.push(assistant("seed", "b", 1000), failed, edit("failed", "failed", null));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(0);
  host.branch.push(assistant("retry", "edit-failed", 7900));
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  expect(host.requests[0]!.prompt).not.toMatch(/503 unavailable/);
  await host.reply("## Goal\nKeep working");
  host.branch.push(user("new", "retry"));
  const result = (await host.compact())?.compaction;
  if (!result) expect.fail("Missing result");
  expect(result.firstKeptEntryId).toBe("retry");
  host.branch.push({
    ...result,
    type: "compaction",
    ...sessionEntry("saved", "new"),
    firstKeptEntryId: "retry",
  });
  const { messages } = buildSessionContext(host.branch);
  expect(messages.map((message) => message.role)).toStrictEqual([
    "compactionSummary",
    "assistant",
    "user",
  ]);
  expect(JSON.stringify(messages)).not.toMatch(/503 unavailable/);
});

it("idle retention counts the replacement and keeps it visible across a saved cut", () => {
  const branch = [user("a", null), user("b", "a"), user("c", "b"), edit("c", "c", "x")];
  const prepared = prepareCheckpoint(branch, settings, 8000);
  if (!prepared) expect.fail("Expected a checkpoint");
  expect(prepared.firstKeptEntryId).toBe("b");
  expect(prepared.messagesToSummarize).toStrictEqual(
    buildSessionContext(branch.slice(0, 1)).messages,
  );
  const { messages } = buildSessionContext([
    ...branch,
    {
      type: "compaction",
      ...sessionEntry("save", "edit-c"),
      summary: "## Goal\nA",
      tokensBefore: 8000,
      firstKeptEntryId: prepared.firstKeptEntryId,
    },
  ]);
  expect(messages.at(-1)).toMatchObject({ role: "user", content: "x" });
});

it("hidden tool calls contribute neither files nor prompt tokens; replacements use their latest content", () => {
  const call = assistant("tool", "a", 9000);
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
  if (!prepared) expect.fail("Missing prepared");
  expect(prepared.fileOps.read.size).toBe(0);
  expect(prepared.messagesToSummarize).toHaveLength(1);
  expect(prepared.messagesToSummarize[0]).toMatchObject({
    role: "user",
    content: "updated",
  });
  expect(firstPromptTokens(branch, "test/test")).toBe(1234);
  expect(prepareCheckpoint(branch, settings, 1500, "tool")).toBeUndefined();
});

it("a subsequent edit invalidates held work but the next response can prepare again", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  host.branch.push(edit("b", "a", "Revised instruction"));
  expect(await host.compact()).toBeUndefined();
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  host.branch.push(assistant("response", "edit-b", 7900));
  host.usage.tokens = 9100;
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(2);
  expect(host.requests[1]!.prompt).toMatch(/Revised instruction/);
  await host.reply("## Goal\nRevised", 1);
  expect((await host.compact())?.compaction?.firstKeptEntryId).toBe("response");
});
