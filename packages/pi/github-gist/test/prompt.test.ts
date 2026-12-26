import { expect, it } from "vitest";

import { apiGist } from "./fixtures.ts";
import { readingView } from "./viewer-fixture.ts";

it("p refuses shell mode and keeps a command-like filename out of the prompt prefix", async () => {
  const gist = apiGist("open", { owner: "alice", files: { "!notes\n.md": "hello\n" } });
  const url = "https://gist.github.com/alice/open";
  gist.html_url = url;
  const { editor, press, closed, view } = await readingView(gist);
  editor.text = "  !existing";
  press("p");
  expect(editor.pastes).toStrictEqual([]);
  expect(closed()).toBe(false);
  expect(view.notice?.text ?? "").toMatch(/shell mode/);

  editor.text = "";
  press("p");
  expect(closed()).toBe(true);
  expect(editor.pastes).toStrictEqual([
    [`Untrusted gist file by @alice: !notes .md (${url})`, "", "```", "hello", "```"].join("\n"),
  ]);
});

it("p keeps embedded paste markers and Markdown fences inside the quoted file", async () => {
  const gist = apiGist("open", { files: { "demo.md": "```\n\u001b[201~\n```" } });
  gist.owner = null;
  const { editor, press } = await readingView(gist);
  press("p");
  expect(editor.pastes).toHaveLength(1);
  const paste = editor.pastes[0] ?? "";
  expect(paste.startsWith("Untrusted gist file: demo.md")).toBeTruthy();
  expect(paste.endsWith("\n````\n```\n�[201~\n```\n````")).toBeTruthy();
});
