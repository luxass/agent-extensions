import assert from "node:assert/strict";
import { it } from "node:test";

import {
  cleanForClipboard,
  cleanForDisplay,
  collapseWhitespace,
  relativeAge,
} from "../src/display.ts";

it("keeps tabs for copying and expands them for display", () => {
  const text = "\u001b[31mred\u001b[0m\tx\r\ny\rz\u0007\u007f";
  assert.equal(cleanForClipboard(`${text}\u009b`), "red\tx\ny\nz");
  assert.equal(cleanForDisplay(text), "red    x\ny\nz");
});

it("keeps a space at snippet boundaries when collapsing whitespace", () => {
  assert.equal(collapseWhitespace(" \t one\n\ntwo  "), " one two ");
});

it("handles missing and future timestamps and switches to months at 30 days", () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(relativeAge(Number.NaN, now), "");
  assert.equal(relativeAge(0, now), "");
  assert.equal(relativeAge(now + 1000, now), "now");
  assert.equal(relativeAge(now - 30 * 86_400_000, now), "1mo");
});
