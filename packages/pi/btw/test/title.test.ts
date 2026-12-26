import { expect, it } from "vitest";

import { formatBtwTitle } from "../src/overlay.ts";
import { MAIN_MODEL, PLAIN_MODEL } from "./fake-pi.ts";

it("the title shows the side thread's model and thinking level", () => {
  expect(formatBtwTitle(MAIN_MODEL, "high")).toBe("claude-main · high");
});

it("the title leaves out thinking when it is off", () => {
  expect(formatBtwTitle(PLAIN_MODEL, "off")).toBe("gpt-plain");
});

it("the title says when there is no model", () => {
  expect(formatBtwTitle(undefined, "medium")).toBe("no model");
});
