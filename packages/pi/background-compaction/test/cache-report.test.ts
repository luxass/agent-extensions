import assert from "node:assert/strict";
import { test } from "node:test";

import type { CompactionResult, SessionEntry } from "@earendil-works/pi-coding-agent";

import { cacheReadout, cacheReport } from "../src/cache-report.ts";

function usage(
  input: number,
  cacheRead: number,
  cacheWrite = 0,
): NonNullable<CompactionResult["usage"]> {
  return {
    input,
    cacheRead,
    cacheWrite,
    output: 1,
    totalTokens: input + cacheRead + cacheWrite + 1,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

test("missing counters are not misses and cache writes count as prompt tokens", () => {
  assert.equal(cacheReadout(), "unknown");
  assert.equal(cacheReadout(usage(0, 0)), "unknown");
  assert.equal(cacheReadout(usage(1, 6, 3)), "6/10 (60%)");
});

test("separates subagent, compaction and main cache reads without inferring permanent misses", () => {
  const assistant = (input: number, read: number) => ({
    type: "message",
    message: { role: "assistant", stopReason: "stop", usage: usage(input, read) },
  });
  const branch = [
    assistant(100, 900),
    { type: "usage", kind: "pi-subagents", note: "explorer", usage: usage(4310, 0) },
    { type: "usage", kind: "pi-subagents", note: "explorer", usage: usage(717, 4307) },
    { type: "compaction", usage: usage(2000, 0) },
    assistant(1000, 0),
    assistant(10, 990),
  ] as SessionEntry[];
  const report = cacheReport(branch, usage(200, 0));
  assert.match(report, /Subagent explorer · 0\/4310/);
  assert.match(report, /Subagent explorer · 4307\/5024 \(86%\)/);
  assert.match(report, /Summary applied · 0\/2000/);
  assert.match(report, /Main \(first after apply\) · 0\/1000/);
  assert.match(report, /Main · 990\/1000/);
  assert.match(report, /Summary held · 0\/200/);
});
