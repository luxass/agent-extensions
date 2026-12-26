import { stripVTControlCharacters } from "node:util";

import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { renderFileBody } from "../src/ui/file-body.ts";
import { reviewView } from "./viewer-fixture.ts";

initTheme("dark", false);
const theme = { fg: (_color: string, text: string) => text } as Theme;

it("reading titles and review diffs show control characters as text", async () => {
  const { explorer, view, render } = await reviewView("2025-01-01T00:00:00Z");
  const gist = explorer.owned?.[0];
  if (!gist || !view.review) expect.fail("Expected a gist and a review");
  gist.description = "a\r\n\tb\u009b\u007f\b\u001b[2Jend";
  view.mode = "reading";
  const title = render().split("\n")[0] ?? "";
  expect(title).toContain("a  b����[2Jend");
  expect(title.includes("\u001b")).toBe(false);

  view.mode = "review";
  view.review.before = "old\u001b[2Jline";
  view.review.after = "new\u001b]52;c;test\u0007";
  const diff = render();
  expect(diff.includes("\u001b[2J")).toBe(false);
  expect(diff.includes("\u001b]52;")).toBe(false);
  const plain = stripVTControlCharacters(diff);
  expect(plain).toContain("old�[2Jline");
  expect(plain).toContain("new�]52;c;test�");
});

for (const filename of ["notes.txt", "notes.md", "notes.ts"]) {
  it(`rendering ${filename} neutralizes terminal commands without changing the source`, () => {
    const content = "// a\u001b[2Jb\u001b]52;c;test\u0007";
    const file = { filename, content, size: content.length, language: undefined, truncated: false };
    const output = renderFileBody(file, 100, theme).join("\n");
    expect(output.includes("\u001b[2J")).toBe(false);
    expect(output.includes("\u001b]52;")).toBe(false);
    expect(stripVTControlCharacters(output)).toContain("a�[2Jb�]52;c;test�");
    expect(file.content).toBe(content);
  });
}
