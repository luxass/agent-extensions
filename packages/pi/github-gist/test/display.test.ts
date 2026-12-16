import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";

import { gistDisplayText, gistLabel, hasGistControls } from "../src/format.ts";
import { renderFileBody } from "../src/ui/file-body.ts";

initTheme("dark", false);
const theme = { fg: (_color: string, text: string) => text } as Theme;

test("gist labels stay on one line while file text keeps indentation and line breaks", () => {
  const text = "a\r\n\tb\u009b\u007f\b";
  assert.equal(gistLabel(text), "a  b���");
  assert.equal(gistDisplayText(text), "a\n\tb���");
  assert.equal(hasGistControls(text), true);
  assert.equal(hasGistControls("a\r\n\tb"), false);
});

for (const filename of ["notes.txt", "notes.md", "notes.ts"]) {
  test(`rendering ${filename} neutralizes terminal commands without changing the source`, () => {
    const content = "// a\u001b[2Jb\u001b]52;c;test\u0007";
    const file = { filename, content, size: content.length, language: undefined, truncated: false };
    const output = renderFileBody(file, 100, theme).join("\n");
    assert.ok(stripVTControlCharacters(output).includes("a�[2Jb�]52;c;test�"));
    assert.equal(file.content, content);
  });
}
