import assert from "node:assert/strict";
import { describe, it } from "node:test";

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
    assert.equal(messageContentText("  hello\n"), "  hello\n");
    assert.equal(messageContentText(content), "first\n\n\n\nlast");
  });

  it("shows image and tool placeholders in order without thinking or empty blocks", () => {
    assert.equal(
      messageContentText(content, { placeholders: true }),
      "first\n\n[Image: image/png]\n\n[Tool call: read]\n\nlast",
    );
  });

  it("skips malformed content and blocks", () => {
    assert.equal(messageContentText({ text: "not a block array" }), "");
    const invalid = [null, 1, { type: "text", text: 0 }, { type: "image" }, { type: "toolCall" }];
    assert.equal(messageContentText(invalid, { placeholders: true }), "");
  });
});
