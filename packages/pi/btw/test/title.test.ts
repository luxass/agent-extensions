import { expect, it } from "vitest";

import { formatBtwTitle } from "../src/overlay.ts";
import { MAIN_MODEL, PLAIN_MODEL } from "./fake-pi.ts";

it("the title shows the model ID and thinking level", () => {
  const model = { ...MAIN_MODEL, name: "Claude Main" };
  expect(formatBtwTitle(model, "high")).toBe("claude-main · high");
});

it("the title leaves out thinking when it is off", () => {
  expect(formatBtwTitle(PLAIN_MODEL, "off")).toBe("gpt-plain");
});

it("the title says when there is no model", () => {
  expect(formatBtwTitle(undefined, "medium")).toBe("no model");
});
