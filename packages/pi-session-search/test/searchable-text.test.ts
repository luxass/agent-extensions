import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractSearchableItems, formatToolCall } from "../src/searchable-text.ts";
import { assistantEntry, nameEntry, shellEntry, toolResultEntry, userEntry } from "./fixtures.ts";

describe("extractSearchableItems", () => {
  it("reads user text from blocks and from plain strings", () => {
    const fromBlocks = extractSearchableItems(userEntry("u1", null, "hello there"));
    assert.equal(fromBlocks.length, 1);
    assert.equal(fromBlocks[0]?.kind, "user");
    assert.equal(fromBlocks[0]?.text, "hello there");
    assert.equal(fromBlocks[0]?.entryId, "u1");
    assert.ok((fromBlocks[0]?.timestamp ?? 0) > 0);

    const fromString = extractSearchableItems({
      type: "message",
      id: "u2",
      parentId: "u1",
      timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: "plain string", timestamp: 1 },
    });
    assert.equal(fromString[0]?.text, "plain string");
    assert.equal(fromString[0]?.parentId, "u1");
  });

  it("splits an assistant entry into its text and one item per tool call, without thinking", () => {
    const items = extractSearchableItems(
      assistantEntry("a1", "u1", "Let me look.", [
        { name: "bash", arguments: { timeout: 30, command: "ls -la" } },
        { name: "read", arguments: { path: "/tmp/file.txt", limit: 20 } },
      ]),
    );
    assert.deepEqual(
      items.map((item) => [item.part, item.kind, item.toolName]),
      [
        [0, "assistant", undefined],
        [1, "toolCall", "bash"],
        [2, "toolCall", "read"],
      ],
    );
    assert.equal(items[0]?.text, "Let me look.");
    assert.equal(items[1]?.text, "bash ls -la\ntimeout: 30");
    assert.ok(items.every((item) => !item.text.includes("secret reasoning")));
  });

  it("numbers parts the same way when the assistant has no text", () => {
    const items = extractSearchableItems(
      assistantEntry("a2", "u1", "", [{ name: "bash", arguments: { command: "pwd" } }]),
    );
    assert.equal(items.length, 1);
    assert.equal(items[0]?.part, 0);
    assert.equal(items[0]?.kind, "toolCall");
  });

  it("keeps full tool results and skips images", () => {
    const longOutput = "line\n".repeat(5000);
    const items = extractSearchableItems(toolResultEntry("r1", "a1", "bash", longOutput));
    assert.equal(items[0]?.kind, "toolResult");
    assert.equal(items[0]?.toolName, "bash");
    assert.equal(items[0]?.text, longOutput);
  });

  it("reads user shell commands with their output", () => {
    const items = extractSearchableItems(shellEntry("s1", null, "git status", "clean"));
    assert.equal(items[0]?.kind, "shell");
    assert.equal(items[0]?.text, "!git status\nclean");
  });

  it("ignores entries without searchable text", () => {
    assert.deepEqual(extractSearchableItems(nameEntry("n1", null, "my session")), []);
    assert.deepEqual(extractSearchableItems({ type: "model_change", id: "m", parentId: null }), []);
    assert.deepEqual(extractSearchableItems(null), []);
    assert.deepEqual(
      extractSearchableItems({
        type: "message",
        id: "x",
        message: { role: "system", content: "prompt" },
      }),
      [],
    );
  });
});

describe("formatToolCall", () => {
  it("puts the primary argument first, then the rest", () => {
    assert.equal(
      formatToolCall("grep", { limit: 5, pattern: "TODO", path: "src" }),
      "grep src\nlimit: 5\npattern: TODO",
    );
  });

  it("falls back to the first string argument, then to the name alone", () => {
    assert.equal(formatToolCall("custom", { flag: true, label: "x" }), "custom x\nflag: true");
    assert.equal(formatToolCall("noargs", {}), "noargs");
    assert.equal(formatToolCall("weird", "not an object"), "weird");
  });
});
