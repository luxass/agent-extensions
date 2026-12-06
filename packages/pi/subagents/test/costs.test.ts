import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  createSubagentReplyUsageWriter,
  emptySubagentUsage,
  SUBAGENT_USAGE_KIND,
} from "../src/costs.ts";

test("native usage records each finished reply with its own model and usage", () => {
  const records: unknown[] = [];
  const pi = {
    appendUsage(record: unknown) {
      records.push(record);
    },
    appendEntry() {
      assert.fail("native reply usage must not also create a legacy entry");
    },
  } as unknown as ExtensionAPI;
  const writeReplyUsage = createSubagentReplyUsageWriter(pi);
  assert.ok(writeReplyUsage);

  const firstUsage = { ...emptySubagentUsage(), input: 20, output: 5, totalTokens: 25 };
  const secondUsage = { ...emptySubagentUsage(), cacheRead: 20, output: 2, totalTokens: 22 };
  writeReplyUsage("investigate", { provider: "one", model: "first", usage: firstUsage });
  assert.deepEqual(records, [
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
  assert.equal(records.length, 2);
  assert.deepEqual(records[1], {
    kind: SUBAGENT_USAGE_KIND,
    note: "investigate",
    provider: "two",
    model: "second",
    usage: secondUsage,
  });
});

test("older Pi versions do not install a native reply usage writer", () => {
  const pi = { appendEntry() {} } as unknown as ExtensionAPI;
  assert.equal(createSubagentReplyUsageWriter(pi), undefined);
});
