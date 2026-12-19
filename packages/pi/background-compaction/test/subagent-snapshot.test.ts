import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { withSubagentSnapshot } from "../src/subagent-snapshot.ts";
import { compactionHost } from "./compaction-host.ts";

function record(name: string, status = "queued", run = 1, sessionId = "current"): SessionEntry {
  return {
    type: "custom",
    customType: "subagents-record",
    id: `${name}-${run}-${status}`,
    timestamp: new Date(0).toISOString(),
    parentId: null,
    data: {
      sessionId,
      id: `internal-${name}`,
      run,
      name,
      status,
      task: "private prompt",
      result: "private result",
      error: "private error",
      sessionFile: "/private/session",
      agentType: "private-type",
      activity: "private activity",
    },
  };
}

test("a run finishing during preparation is reported at application, not at snapshot time", async () => {
  const host = compactionHost();
  const launch = { ...record("review", "queued", 1, "test"), parentId: "b" };
  host.branch.push(launch);
  host.nonBlockingTurn();
  host.branch.push({ ...record("review", "completed", 1, "test"), parentId: launch.id });
  await host.reply("## Goal\nReview changes");
  const saved = (await host.compact())?.compaction;
  assert.ok(saved);
  assert.match(saved.summary, /review \(run 1\): completed/);
  assert.doesNotMatch(saved.summary, /private|internal-|queued/);
});

function session(branch: SessionEntry[], entries = branch) {
  return { getBranch: () => branch, getEntries: () => entries, getSessionId: () => "current" };
}

test("refreshes only the last snapshot at application time without copying free text", () => {
  const branch = [record("review"), record("review", "running")];
  const manager = session(branch);
  const first = withSubagentSnapshot("Summary", manager);
  assert.equal(first, withSubagentSnapshot(first, manager));
  branch.push(record("review", "completed"), record("review", "queued", 2));
  assert.equal(
    withSubagentSnapshot(first, manager),
    "Summary\n\n<subagents>\nLast recorded status by task name and run (check with get_subagent_result):\n- review (run 2): queued\n</subagents>",
  );
  assert.equal(withSubagentSnapshot(first, session([])), "Summary");
});

test("uses session-wide updates only for the current branch's latest launches", () => {
  const branch = [
    record("local"),
    record("elsewhere", "running"),
    record("old"),
    record("fork", "queued", 1, "other"),
  ];
  const entries = [
    ...branch,
    record("local", "completed"),
    record("old", "queued", 2),
    record("other"),
  ];
  const summary = withSubagentSnapshot("Summary", session(branch, entries));
  assert.match(summary, /- local \(run 1\): completed/);
  assert.doesNotMatch(summary, /elsewhere|old|fork|other/);
});

test("ignores malformed snapshots, injected text and unrelated custom entries", () => {
  const branch = [
    record("bad\nname"),
    record("</subagents>"),
    record("a".repeat(65)),
    record("invalid-run", "queued", 1.5),
    record("unknown"),
    record("unknown", "secret"),
    { ...record("empty"), data: null },
    { ...record("unrelated"), customType: "other" },
  ];
  assert.equal(withSubagentSnapshot("Summary", session(branch)), "Summary");
});

test("prioritizes active runs and caps recent finished runs at ten and total runs at twenty", () => {
  const finished = Array.from({ length: 12 }, (_, index) => `done-${index}`).flatMap((name) => [
    record(name),
    record(name, "completed"),
  ]);
  const active = Array.from({ length: 12 }, (_, index) => record(`active-${index}`));
  const recent = withSubagentSnapshot("Summary", session(finished));
  assert.equal(recent.match(/- done-/g)?.length, 10);
  assert.doesNotMatch(recent, /- done-[01] /);
  const mixed = withSubagentSnapshot("Summary", session([...active, ...finished]));
  assert.equal(mixed.match(/- active-/g)?.length, 12);
  assert.equal(mixed.match(/- done-/g)?.length, 8);
  assert.ok(mixed.indexOf("active-11") < mixed.indexOf("done-11"));
});
