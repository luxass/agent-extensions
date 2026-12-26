import { describe, expect, it } from "vitest";

import { messageContentText } from "../src/content.ts";

describe("messageContentText", () => {
  const content = [
    { type: "text", text: "first" },
    { type: "image", mimeType: "image/png" },
    { type: "text", text: "" },
    { type: "thinking", text: "hidden" },
    { type: "toolCall", name: "read" },
    { type: "text", text: "last" },
  ];

  it("preserves plain strings and empty text block separators for search", () => {
    expect(messageContentText("  hello\n")).toBe("  hello\n");
    expect(messageContentText(content)).toBe("first\n\n\n\nlast");
  });

  it("shows image and tool placeholders in order without thinking or empty blocks", () => {
    expect(messageContentText(content, { placeholders: true })).toBe(
      "first\n\n[Image: image/png]\n\n[Tool call: read]\n\nlast",
    );
  });

  it("skips malformed content and blocks", () => {
    expect(messageContentText({ text: "not a block array" })).toBe("");
    const invalid = [null, 1, { type: "text", text: 0 }, { type: "image" }, { type: "toolCall" }];
    const valid = { type: "text", text: "still visible" };
    expect(messageContentText([...invalid, valid], { placeholders: true })).toBe("still visible");
  });
});
