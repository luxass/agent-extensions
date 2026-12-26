import type { Theme } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("folding from inside a long file anchors the viewport to its header", () => {
  const { reader, detail, render } = openReader();
  reader.scrollTo(60);
  // Two quick presses can arrive before Pi draws the folded frame.
  reader.toggleSelected(detail);
  reader.toggleSelected(detail);
  expect(render()[0] ?? "").toMatch(/› ▾ a.txt/);
  reader.scrollTo(60);
  reader.toggleSelected(detail);
  expect(render()[0] ?? "").toMatch(/› ▸ a.txt/);
  reader.toggleSelected(detail);
  expect(render()[0] ?? "").toMatch(/› ▾ a.txt/);
});

it("scrolling retargets file actions before the next render", () => {
  const { reader, detail, render } = openReader();
  reader.scrollBy(250);
  expect(reader.selectedFile(detail)?.filename).toBe("c.txt");
  render();
  reader.moveCursor(detail, -1);
  expect(reader.selectedFile(detail)?.filename).toBe("b.txt");
  reader.scrollTo(0);
  expect(reader.selectedFile(detail)?.filename).toBe("a.txt");
});

it("scrolling keeps an explicitly selected file while its header is visible", () => {
  const { reader, detail, render } = openReader();
  reader.selectFile("b.txt");
  expect(render()[0] ?? "").toMatch(/› ▾ b.txt/);
  reader.scrollBy(-2);
  expect(reader.selectedFile(detail)?.filename).toBe("b.txt");
  reader.scrollBy(-10);
  expect(reader.selectedFile(detail)?.filename).toBe("a.txt");
});
