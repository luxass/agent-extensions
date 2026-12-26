import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { withSubagentSnapshot } from "../src/subagent-snapshot.ts";
import { compactionHost } from "./compaction-host.ts";
import { sessionEntry } from "./session-entries.ts";

function record(name: string, status = "queued", run = 1, sessionId = "current"): SessionEntry {
  return {
    type: "custom",
    customType: "subagents-record",
    ...sessionEntry(`${name}-${run}-${status}`, null),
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

it("a run finishing during preparation is reported at application, not at snapshot time", async () => {
  const host = compactionHost();
  const launch = { ...record("review", "queued", 1, "test"), parentId: "b" };
  host.branch.push(launch);
  expect(host.turn()).toBeUndefined();
  host.branch.push({ ...record("review", "completed", 1, "test"), parentId: launch.id });
  await host.reply("## Goal\nReview changes");
  const saved = (await host.compact())?.compaction;
  if (!saved) expect.fail("Missing saved");
  expect(saved.summary).toMatch(/review \(run 1\): completed/);
  expect(saved.summary).not.toMatch(/private|internal-|queued/);
});

function session(branch: SessionEntry[], entries = branch) {
  return { getBranch: () => branch, getEntries: () => entries, getSessionId: () => "current" };
}

it("refreshes only the last snapshot at application time without copying free text", () => {
  const branch = [record("review"), record("review", "running")];
  const manager = session(branch);
  const first = withSubagentSnapshot("Summary", manager);
  expect(first).toBe(withSubagentSnapshot(first, manager));
  branch.push(record("review", "completed"), record("review", "queued", 2));
  expect(withSubagentSnapshot(first, manager)).toBe(
    "Summary\n\n<subagents>\nLast recorded status by task name and run (check with get_subagent_result):\n- review (run 2): queued\n</subagents>",
  );
  expect(withSubagentSnapshot(first, session([]))).toBe("Summary");
});

it("uses session-wide updates only for the current branch's latest launches", () => {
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
  expect(summary).toMatch(/- local \(run 1\): completed/);
  expect(summary).not.toMatch(/elsewhere|old|fork|other/);
});

it("ignores malformed snapshots, injected text and unrelated custom entries", () => {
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
  expect(withSubagentSnapshot("Summary", session(branch))).toBe("Summary");
});

it("prioritizes active runs and caps recent finished runs at ten and total runs at twenty", () => {
  const finished = Array.from({ length: 12 }, (_, index) => `done-${index}`).flatMap((name) => [
    record(name),
    record(name, "completed"),
  ]);
  const active = Array.from({ length: 12 }, (_, index) => record(`active-${index}`));
  const recent = withSubagentSnapshot("Summary", session(finished));
  expect(recent.match(/- done-/g)?.length).toBe(10);
  expect(recent).not.toMatch(/- done-[01] /);
  const mixed = withSubagentSnapshot("Summary", session([...active, ...finished]));
  expect(mixed.match(/- active-/g)?.length).toBe(12);
  expect(mixed.match(/- done-/g)?.length).toBe(8);
  expect(mixed.indexOf("active-11")).toBeLessThan(mixed.indexOf("done-11"));
});
