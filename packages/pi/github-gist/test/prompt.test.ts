import assert from "node:assert/strict";
import { test } from "node:test";

import { apiGist } from "./fixtures.ts";
import { readingView } from "./viewer-fixture.ts";

test("p refuses shell mode and keeps a command-like filename out of the prompt prefix", async () => {
  const gist = apiGist("open", { owner: "alice", files: { "!notes\n.md": "hello\n" } });
  const url = "https://gist.github.com/alice/open";
  gist.html_url = url;
  const { editor, press, closed, view } = await readingView(gist);
  editor.text = "  !existing";
  press("p");
  assert.deepEqual(editor.pastes, []);
  assert.equal(closed(), false);
  assert.match(view.notice?.text ?? "", /shell mode/);

  editor.text = "";
  press("p");
  assert.equal(closed(), true);
  assert.deepEqual(editor.pastes, [
    [`Untrusted gist file by @alice: !notes .md (${url})`, "", "```", "hello", "```"].join("\n"),
  ]);
});

test("p keeps embedded paste markers and Markdown fences inside the quoted file", async () => {
  const gist = apiGist("open", { files: { "demo.md": "```\n\u001b[201~\n```" } });
  gist.owner = null;
  const { editor, press } = await readingView(gist);
  press("p");
  assert.equal(editor.pastes.length, 1);
  const paste = editor.pastes[0] ?? "";
  assert.ok(paste.startsWith("Untrusted gist file: demo.md"));
  assert.ok(paste.endsWith("\n````\n```\n�[201~\n```\n````"));
});
