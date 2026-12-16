import assert from "node:assert/strict";
import { test } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { parseGistDetail } from "../src/gists.ts";
import { FileBodyCache } from "../src/ui/file-body.ts";
import { GistReader } from "../src/ui/gist-reader.ts";
import { apiGist } from "./fixtures.ts";

const theme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as Theme;

function openReader() {
  const content = "line\n".repeat(100);
  const files = { "a.txt": content, "b.txt": content, "c.txt": content };
  const detail = parseGistDetail(apiGist("g", { files }));
  const reader = new GistReader();
  const bodies = new FileBodyCache(theme);
  reader.show(detail.id);
  const render = () => reader.render(detail, bodies, 60, 10, theme);
  render();
  return { reader, detail, render };
}

test("folding from inside a long file anchors the viewport to its header", () => {
  const { reader, detail, render } = openReader();
  reader.scrollTo(60);
  // Two quick presses can arrive before Pi draws the folded frame.
  reader.toggleSelected(detail);
  reader.toggleSelected(detail);
  assert.match(render()[0] ?? "", /› ▾ a.txt/);
  reader.scrollTo(60);
  reader.toggleSelected(detail);
  assert.match(render()[0] ?? "", /› ▸ a.txt/);
  reader.toggleSelected(detail);
  assert.match(render()[0] ?? "", /› ▾ a.txt/);
});

test("scrolling retargets file actions before the next render", () => {
  const { reader, detail, render } = openReader();
  reader.scrollBy(250);
  assert.equal(reader.selectedFile(detail)?.filename, "c.txt");
  render();
  reader.moveCursor(detail, -1);
  assert.equal(reader.selectedFile(detail)?.filename, "b.txt");
  reader.scrollTo(0);
  assert.equal(reader.selectedFile(detail)?.filename, "a.txt");
});

test("scrolling keeps an explicitly selected file while its header is visible", () => {
  const { reader, detail, render } = openReader();
  reader.selectFile("b.txt");
  assert.match(render()[0] ?? "", /› ▾ b.txt/);
  reader.scrollBy(-2);
  assert.equal(reader.selectedFile(detail)?.filename, "b.txt");
  reader.scrollBy(-10);
  assert.equal(reader.selectedFile(detail)?.filename, "a.txt");
});
