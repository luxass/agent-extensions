import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { TuiMouseEvent } from "@earendil-works/pi-tui";

import { imageLineWidth, Viewport } from "../src/viewport.ts";

const CLICK: TuiMouseEvent = {
  type: "click",
  button: "left",
  x: 0,
  y: 0,
  width: 10,
  height: 3,
  screenX: 0,
  screenY: 0,
  shift: false,
  alt: false,
  ctrl: false,
};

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

  test("names a Kitty image cut at the top, then shows the lines after it", () => {
    assert.deepEqual(view(["a", kittyLine(3), "", "", "b"], 2, 2), ["[cut]", "b"]);
  });

  test("names a Kitty image cut at the bottom in place of all its rows", () => {
    assert.deepEqual(view(["a", kittyLine(3), "", "", "b", "c"], 3, 0), ["a", "[cut]", "b"]);
  });

  test("names an iTerm2 image cut at the bottom or the top in place of all its rows", () => {
    const lines = ["a", "", "", iterm2Line(3), "b"];
    assert.deepEqual(view(lines, 2, 0), ["a", "[cut]"]);
    assert.deepEqual(view(lines, 2, 2), ["[cut]", "b"]);
  });

  test("pads only after the last line once a cut image leaves nothing to show", () => {
    assert.deepEqual(view(["a", "b", kittyLine(3), "", ""], 3, 1), ["b", "[cut]", ""]);
  });

  test("routes a click below a cut image to the line shown there", () => {
    const clicked: number[] = [];
    const lines = ["a", kittyLine(3), "", "", "b"];
    const content = {
      render: () => lines,
      handleMouse: (event: TuiMouseEvent) => {
        clicked.push(event.y);
        return { handled: true };
      },
      invalidate() {},
    };
    const viewport = new Viewport(content, () => {});
    viewport.maxHeight = 3;
    viewport.render(10);
    viewport.handleMouse({ ...CLICK, y: 2 });
    assert.deepEqual(clicked, [4]);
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
