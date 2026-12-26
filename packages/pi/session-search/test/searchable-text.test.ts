import { describe, expect, it } from "vitest";

import { extractSearchableItems, formatToolCall } from "../src/searchable-text.ts";
import { assistantEntry, nameEntry, shellEntry, toolResultEntry, userEntry } from "./fixtures.ts";

describe("extractSearchableItems", () => {
  it("reads user text from blocks and from plain strings", () => {
    const fromBlocks = extractSearchableItems(userEntry("u1", null, "hello there"));
    expect(fromBlocks).toHaveLength(1);
    expect(fromBlocks[0]?.kind).toBe("user");
    expect(fromBlocks[0]?.text).toBe("hello there");
    expect(fromBlocks[0]?.entryId).toBe("u1");

    const fromString = extractSearchableItems({
      type: "message",
      id: "u2",
      parentId: "u1",
      timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: "plain string", timestamp: 1 },
    });
    expect(fromString[0]?.text).toBe("plain string");
    expect(fromString[0]?.parentId).toBe("u1");
    expect(fromString[0]?.timestamp).toBe(Date.UTC(2026, 0, 1));
  });

  it("splits an assistant entry into its text and one item per tool call, without thinking", () => {
    const items = extractSearchableItems(
      assistantEntry("a1", "u1", "Let me look.", [
        { name: "bash", arguments: { timeout: 30, command: "ls -la" } },
        { name: "read", arguments: { path: "/tmp/file.txt", limit: 20 } },
      ]),
    );
    expect(items.map((item) => [item.part, item.kind, item.toolName])).toStrictEqual([
      [0, "assistant", undefined],
      [1, "toolCall", "bash"],
      [2, "toolCall", "read"],
    ]);
    expect(items[0]?.text).toBe("Let me look.");
    expect(items[1]?.text).toBe("bash ls -la\ntimeout: 30");
    expect(items.every((item) => !item.text.includes("secret reasoning"))).toBeTruthy();
  });

  it("numbers parts the same way when the assistant has no text", () => {
    const items = extractSearchableItems(
      assistantEntry("a2", "u1", "", [{ name: "bash", arguments: { command: "pwd" } }]),
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.part).toBe(0);
    expect(items[0]?.kind).toBe("toolCall");
  });

  it("keeps full tool results and skips images", () => {
    const longOutput = "line\n".repeat(5000);
    const items = extractSearchableItems(toolResultEntry("r1", "a1", "bash", longOutput));
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("toolResult");
    expect(items[0]?.toolName).toBe("bash");
    expect(items[0]?.text).toBe(longOutput);
  });

  it("reads user shell commands with their output", () => {
    const items = extractSearchableItems(shellEntry("s1", null, "git status", "clean"));
    expect(items[0]?.kind).toBe("shell");
    expect(items[0]?.text).toBe("!git status\nclean");
  });

  it("ignores entries without searchable text", () => {
    expect(extractSearchableItems(nameEntry("n1", null, "my session"))).toStrictEqual([]);
    expect(extractSearchableItems({ type: "model_change", id: "m", parentId: null })).toStrictEqual(
      [],
    );
    expect(extractSearchableItems(null)).toStrictEqual([]);
    expect(
      extractSearchableItems({
        type: "message",
        id: "x",
        message: { role: "system", content: "prompt" },
      }),
    ).toStrictEqual([]);
  });
});

describe("formatToolCall", () => {
  it("puts the primary argument first, then the rest", () => {
    expect(formatToolCall("grep", { limit: 5, pattern: "TODO", path: "src" })).toBe(
      "grep src\nlimit: 5\npattern: TODO",
    );
  });

  it("falls back to the first string argument, then to the name alone", () => {
    expect(formatToolCall("custom", { flag: true, label: "x" })).toBe("custom x\nflag: true");
    expect(formatToolCall("noargs", {})).toBe("noargs");
    expect(formatToolCall("weird", "not an object")).toBe("weird");
  });
});
