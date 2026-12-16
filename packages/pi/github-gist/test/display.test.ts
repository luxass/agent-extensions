import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";

import { renderFileBody } from "../src/ui/file-body.ts";
import { reviewView } from "./viewer-fixture.ts";

initTheme("dark", false);
const theme = { fg: (_color: string, text: string) => text } as Theme;

test("reading titles and review diffs show control characters as text", async () => {
  const { explorer, view, render } = await reviewView("2025-01-01T00:00:00Z");
  const gist = explorer.owned?.[0];
  assert.ok(gist && view.review);
  gist.description = "a\r\n\tb\u009b\u007f\b\u001b[2Jend";
  view.mode = "reading";
  const title = render().split("\n")[0] ?? "";
  assert.ok(title.includes("a  b����[2Jend"));
  assert.equal(title.includes("\u001b"), false);

  view.mode = "review";
  view.review.before = "old\u001b[2Jline";
  view.review.after = "new\u001b]52;c;test\u0007";
  const diff = render();
  assert.equal(diff.includes("\u001b[2J"), false);
  assert.equal(diff.includes("\u001b]52;"), false);
  const plain = stripVTControlCharacters(diff);
  assert.ok(plain.includes("old�[2Jline"));
  assert.ok(plain.includes("new�]52;c;test�"));
});

for (const filename of ["notes.txt", "notes.md", "notes.ts"]) {
  test(`rendering ${filename} neutralizes terminal commands without changing the source`, () => {
    const content = "// a\u001b[2Jb\u001b]52;c;test\u0007";
    const file = { filename, content, size: content.length, language: undefined, truncated: false };
    const output = renderFileBody(file, 100, theme).join("\n");
    assert.equal(output.includes("\u001b[2J"), false);
    assert.equal(output.includes("\u001b]52;"), false);
    assert.ok(stripVTControlCharacters(output).includes("a�[2Jb�]52;c;test�"));
    assert.equal(file.content, content);
  });
}
