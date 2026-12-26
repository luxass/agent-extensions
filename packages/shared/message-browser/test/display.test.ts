import { expect, it } from "vitest";

import {
  cleanForClipboard,
  cleanForDisplay,
  collapseWhitespace,
  relativeAge,
} from "../src/display.ts";

it("keeps tabs for copying and expands them for display", () => {
  const text = "\u001b[31mred\u001b[0m\tx\r\ny\rz\u0007\u007f";
  expect(cleanForClipboard(`${text}\u009b`)).toBe("red\tx\ny\nz");
  expect(cleanForDisplay(text)).toBe("red    x\ny\nz");
});

it("keeps a space at snippet boundaries when collapsing whitespace", () => {
  expect(collapseWhitespace(" \t one\n\ntwo  ")).toBe(" one two ");
});

it("handles missing and future timestamps and switches to months at 30 days", () => {
  const now = Date.UTC(2026, 0, 1);
  expect(relativeAge(Number.NaN, now)).toBe("");
  expect(relativeAge(0, now)).toBe("");
  expect(relativeAge(now + 1000, now)).toBe("now");
  expect(relativeAge(now - 29 * 86_400_000, now)).toBe("29d");
  expect(relativeAge(now - 30 * 86_400_000, now)).toBe("1mo");
});
