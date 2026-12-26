import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import {
  createSubagentReplyUsageWriter,
  emptySubagentUsage,
  SUBAGENT_USAGE_KIND,
} from "../src/costs.ts";

it("native usage records each finished reply with its own model and usage", () => {
  const records: unknown[] = [];
  const pi = {
    appendUsage(record: unknown) {
      records.push(record);
    },
    appendEntry() {
      expect.fail("native reply usage must not also create a legacy entry");
    },
  } as unknown as ExtensionAPI;
  const writeReplyUsage = createSubagentReplyUsageWriter(pi);
  if (!writeReplyUsage) expect.fail("Missing writeReplyUsage");

  const firstUsage = { ...emptySubagentUsage(), input: 20, output: 5, totalTokens: 25 };
  const secondUsage = { ...emptySubagentUsage(), cacheRead: 20, output: 2, totalTokens: 22 };
  writeReplyUsage("investigate", { provider: "one", model: "first", usage: firstUsage });
  expect(records).toStrictEqual([
    {
      kind: SUBAGENT_USAGE_KIND,
      note: "investigate",
      provider: "one",
      model: "first",
      usage: firstUsage,
    },
  ]);

  writeReplyUsage("investigate", { provider: "one", model: "first", usage: emptySubagentUsage() });
  writeReplyUsage("investigate", { provider: "two", model: "second", usage: secondUsage });
  expect(records).toHaveLength(2);
  expect(records[1]).toStrictEqual({
    kind: SUBAGENT_USAGE_KIND,
    note: "investigate",
    provider: "two",
    model: "second",
    usage: secondUsage,
  });
});

it("older Pi versions do not install a native reply usage writer", () => {
  const pi = { appendEntry() {} } as unknown as ExtensionAPI;
  expect(createSubagentReplyUsageWriter(pi)).toBeUndefined();
});
