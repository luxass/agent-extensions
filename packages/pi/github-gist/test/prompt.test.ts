import assert from "node:assert/strict";
import { test } from "node:test";

import { gistPromptText } from "../src/format.ts";

const url = "https://gist.github.com/abc";

test("a gist filename cannot start a shell command or break the source label", () => {
  const paste = gistPromptText(
    { owner: "alice", url },
    { filename: "!notes\n.md", content: "hello\n" },
  );
  assert.deepEqual(paste.split("\n"), [
    `Untrusted gist file by @alice: !notes .md (${url})`,
    "",
    "```",
    "hello",
    "```",
  ]);
});

test("embedded paste markers and Markdown fences stay inside the quoted file", () => {
  const paste = gistPromptText(
    { owner: undefined, url },
    { filename: "demo.md", content: "```\n\u001b[201~\n```" },
  );
  assert.ok(paste.startsWith("Untrusted gist file: demo.md"));
  assert.ok(paste.endsWith("\n````\n```\n�[201~\n```\n````"));
});
