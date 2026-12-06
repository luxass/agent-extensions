import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { imageLineWidth, Viewport } from "../src/viewport.ts";

/** A Kitty image line that draws across `rows` rows below it, as pi-tui's Image renders it. */
function kittyLine(rows: number): string {
  return `\u001b_Ga=T,f=100,q=2,C=1,c=4,r=${rows},i=7;AAAA\u001b\\`;
}

/** An iTerm2 image line that draws across `rows` rows ending at it, as pi-tui's Image renders it. */
function iterm2Line(rows: number): string {
  return `\u001b[${rows - 1}A\u001b]1337;File=inline=1;size=3;width=4;height=auto:AAAA\u0007`;
}

/** The visible lines of `lines` in a viewport `height` rows tall, scrolled to `top`. */
function view(lines: string[], height: number, top: number): string[] {
  const viewport = new Viewport({ render: () => lines, invalidate() {} }, () => {});
  viewport.maxHeight = height;
  viewport.cutImage = () => "[cut]";
  viewport.render(10);
  viewport.scrollTo(top);
  return viewport.render(10);
}

describe("Viewport images", () => {
  test("keeps an image that fits", () => {
    const lines = ["a", kittyLine(3), "", "", "b"];
    assert.deepEqual(view(lines, 4, 0), lines.slice(0, 4));
    const iterm2 = ["a", "", "", iterm2Line(3), "b"];
    assert.deepEqual(view(iterm2, 4, 1), iterm2.slice(1));
  });

  test("names a Kitty image cut at the top on its first visible row", () => {
    assert.deepEqual(view(["a", kittyLine(3), "", "", "b"], 2, 2), ["[cut]", ""]);
  });

  test("names a Kitty image cut at the bottom in place of its line", () => {
    assert.deepEqual(view(["a", kittyLine(3), "", "", "b"], 3, 0), ["a", "[cut]", ""]);
  });

  test("names an iTerm2 image cut at the bottom and drops its line when cut at the top", () => {
    const lines = ["a", "", "", iterm2Line(3), "b"];
    assert.deepEqual(view(lines, 2, 0), ["a", "[cut]"]);
    assert.deepEqual(view(lines, 2, 2), ["[cut]", ""]);
  });
});

describe("imageLineWidth", () => {
  test("measures where the cursor ends after an image line", () => {
    assert.equal(imageLineWidth("plain text"), undefined);
    // Kitty keeps the cursor in place. iTerm2 moves it past the image.
    assert.equal(imageLineWidth(`ab${kittyLine(3)}`), 2);
    assert.equal(imageLineWidth(`ab${iterm2Line(3)}`), 6);
  });
});
