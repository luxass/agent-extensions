import { beforeEach, describe, expect, it } from "vitest";

import { HOUR, MINUTE, registerTools, START, useScheduleClock } from "./fake-host.ts";

beforeEach(useScheduleClock);

it("registers the tools to start, list, and cancel timed jobs and watches", () => {
  const { host } = registerTools();
  expect([...host.tools.keys()]).toStrictEqual([
    "schedule_job",
    "watch_job",
    "list_scheduled_jobs",
    "cancel_scheduled_job",
  ]);
});

describe("schedule_job", () => {
  it("schedules a job after a delay", async () => {
    const { scheduler, run } = registerTools();
    const text = await run("schedule_job", {
      name: "check-ci",
      prompt: "Check CI.",
      delay: "1h30m",
    });

    expect(scheduler.pending()[0]?.dueAt).toBe(START + 90 * MINUTE);
    expect(text).toMatch(/^Scheduled check-ci for 17:30 \(in 1h 30m\)\./);
    expect(text).toMatch(/Do not wait for it or check on it\.$/);
  });

  it("schedules a job at a clock time", async () => {
    const { scheduler, run } = registerTools();
    await run("schedule_job", { name: "standup", prompt: "Standup.", at: "18:00" });
    expect(scheduler.pending()[0]?.dueAt).toBe(START + 2 * HOUR);
  });

  it("starts a repeating job one interval from now when no time is given", async () => {
    const { scheduler, run } = registerTools();
    const text = await run("schedule_job", { name: "ping", prompt: "Ping.", every: "30m" });

    expect(scheduler.pending()[0]?.dueAt).toBe(START + 30 * MINUTE);
    expect(scheduler.pending()[0]?.every).toBe(30 * MINUTE);
    expect(text).toMatch(/, then every 30m\./);
  });

  it("keeps skip_if_late and mentions it", async () => {
    const { scheduler, run } = registerTools();
    const text = await run("schedule_job", {
      name: "merge",
      prompt: "Merge PR 59.",
      delay: "5m",
      skip_if_late: "5m",
    });

    expect(scheduler.pending()[0]?.skipIfLate).toBe(5 * MINUTE);
    expect(text).toMatch(/A run that would start more than 5m late is skipped\./);
  });

  it("says when the job waits for an interactive run", async () => {
    const { run } = registerTools({ runsJobs: false });
    const text = await run("schedule_job", { name: "later", prompt: "Later.", delay: "5m" });
    expect(text).toMatch(/runs when this session is next open in the terminal/);
  });

  it("rejects unclear times with a message the model can act on", async () => {
    const { host, run } = registerTools();
    const base = { name: "check-ci", prompt: "Check CI." };
    const invalid: [Record<string, unknown>, RegExp][] = [
      [{}, /Give delay, at, or every\./],
      [{ delay: "5m", at: "18:00" }, /either delay or at, not both/],
      [{ delay: "5" }, /delay "5" is not a duration/],
      [{ at: "6pm" }, /at "6pm" is not a time/],
      [{ every: "often" }, /every "often" is not a duration/],
      [{ delay: "5m", skip_if_late: "soon" }, /skip_if_late "soon" is not a duration/],
      [{ every: "30s" }, /at most once a minute/],
    ];
    for (const [params, message] of invalid) {
      const result = run("schedule_job", { ...base, ...params });
      await expect(result, JSON.stringify(params)).rejects.toThrow(message);
    }
    expect(host.entries).toStrictEqual([]);
  });

  it("fails before a session has started", async () => {
    const { run } = registerTools({ withSession: false });
    await expect(
      run("schedule_job", { name: "check-ci", prompt: "Check CI.", delay: "5m" }),
    ).rejects.toThrow(/not available until the session has started/);
  });
});

describe("list_scheduled_jobs and cancel_scheduled_job", () => {
  it("lists pending jobs, the next one first, with their repeat and limit", async () => {
    const { run } = registerTools();
    expect(await run("list_scheduled_jobs", {})).toBe("No jobs are scheduled.");

    await run("schedule_job", { name: "ping", prompt: "Ping.\nMore.", every: "30m" });
    await run("schedule_job", {
      name: "merge",
      prompt: "Merge PR 59.",
      delay: "5m",
      skip_if_late: "2m",
    });

    expect(await run("list_scheduled_jobs", {})).toBe(
      [
        "merge · 16:05 (in 5m) · skip if 2m late · Merge PR 59.",
        "ping · 16:30 (in 30m) · every 30m · Ping.",
      ].join("\n"),
    );
  });

  it("cancels a pending job by name", async () => {
    const { scheduler, run } = registerTools();
    await run("schedule_job", { name: "ping", prompt: "Ping.", every: "30m" });

    expect(await run("cancel_scheduled_job", { name: "ping" })).toBe("Cancelled ping.");
    expect(scheduler.pending()).toStrictEqual([]);
    await expect(run("cancel_scheduled_job", { name: "ping" })).rejects.toThrow(/No pending job/);
  });
});
