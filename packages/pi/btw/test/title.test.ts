import assert from "node:assert/strict";
import { test } from "node:test";

import { formatBtwTitle } from "../src/overlay.ts";
import { MAIN_MODEL, PLAIN_MODEL } from "./fake-pi.ts";

test("the title shows the side thread's model and thinking level", () => {
  assert.equal(formatBtwTitle(MAIN_MODEL, "high"), "claude-main · high");
});

test("the title leaves out thinking when it is off", () => {
  assert.equal(formatBtwTitle(PLAIN_MODEL, "off"), "gpt-plain");
});

test("the title says when there is no model", () => {
  assert.equal(formatBtwTitle(undefined, "medium"), "no model");
});
