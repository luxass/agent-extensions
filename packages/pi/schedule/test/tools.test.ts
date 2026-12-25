import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { JobScheduler } from "../src/jobs.ts";
import { registerScheduleTools } from "../src/tools.ts";
import { createFakeHost, FAKE_SESSION_ID, type FakeHost } from "./fake-host.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** 16:00 local time on 2026-12-03. Mock timers start the clock here. */
const START = new Date(2026, 11, 3, 16, 0, 0).getTime();

interface Registered {
  host: FakeHost;
  scheduler: JobScheduler;
  /** Runs a tool the way Pi does and returns its text, or rejects with the tool's error. */
  run: (name: string, params: Record<string, unknown>) => Promise<string>;
}

function register(options: { runsJobs?: boolean; withSession?: boolean } = {}): Registered {
  const host = createFakeHost();
  const scheduler = new JobScheduler(host.pi, host.ctx, FAKE_SESSION_ID, options.runsJobs ?? true);
  registerScheduleTools(host.pi, () => (options.withSession === false ? undefined : scheduler));

  async function run(name: string, params: Record<string, unknown>): Promise<string> {
    const tool = host.tools.get(name);
    if (!tool) throw new Error(`No tool named ${name}`);
    const result = await tool.execute("call-1", params, undefined, undefined, host.toolContext);
    return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  }

  return { host, scheduler, run };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
});

afterEach(() => {
  mock.timers.reset();
});

test("registers the tools to start, list, and cancel timed jobs and watches", () => {
  const { host } = register();
  assert.deepEqual(
    [...host.tools.keys()],
    ["schedule_job", "watch_job", "list_scheduled_jobs", "cancel_scheduled_job"],
  );
});

describe("schedule_job", () => {
  test("schedules a job after a delay", async () => {
    const { scheduler, run } = register();
    const text = await run("schedule_job", {
      name: "check-ci",
      prompt: "Check CI.",
      delay: "1h30m",
    });

    assert.equal(scheduler.pending()[0]?.dueAt, START + 90 * MINUTE);
    assert.match(text, /^Scheduled check-ci for 17:30 \(in 1h 30m\)\./);
    assert.match(text, /Do not wait for it or check on it\.$/);
  });

  test("schedules a job at a clock time", async () => {
    const { scheduler, run } = register();
    await run("schedule_job", { name: "standup", prompt: "Standup.", at: "18:00" });
    assert.equal(scheduler.pending()[0]?.dueAt, START + 2 * HOUR);
  });

  test("starts a repeating job one interval from now when no time is given", async () => {
    const { scheduler, run } = register();
    const text = await run("schedule_job", { name: "ping", prompt: "Ping.", every: "30m" });

    assert.equal(scheduler.pending()[0]?.dueAt, START + 30 * MINUTE);
    assert.equal(scheduler.pending()[0]?.every, 30 * MINUTE);
    assert.match(text, /, then every 30m\./);
  });

  test("keeps skip_if_late and mentions it", async () => {
    const { scheduler, run } = register();
    const text = await run("schedule_job", {
      name: "merge",
      prompt: "Merge PR 59.",
      delay: "5m",
      skip_if_late: "5m",
    });

    assert.equal(scheduler.pending()[0]?.skipIfLate, 5 * MINUTE);
    assert.match(text, /A run that would start more than 5m late is skipped\./);
  });

  test("says when the job waits for an interactive run", async () => {
    const { run } = register({ runsJobs: false });
    const text = await run("schedule_job", { name: "later", prompt: "Later.", delay: "5m" });
    assert.match(text, /runs when this session is next open in the terminal/);
  });

  test("rejects unclear times with a message the model can act on", async () => {
    const { host, run } = register();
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
      await assert.rejects(run("schedule_job", { ...base, ...params }), message);
    }
    assert.deepEqual(host.entries, []);
  });

  test("fails before a session has started", async () => {
    const { run } = register({ withSession: false });
    await assert.rejects(
      run("schedule_job", { name: "check-ci", prompt: "Check CI.", delay: "5m" }),
      /not available until the session has started/,
    );
  });
});

describe("list_scheduled_jobs and cancel_scheduled_job", () => {
  test("lists pending jobs, the next one first, with their repeat and limit", async () => {
    const { run } = register();
    assert.equal(await run("list_scheduled_jobs", {}), "No jobs are scheduled.");

    await run("schedule_job", { name: "ping", prompt: "Ping.\nMore.", every: "30m" });
    await run("schedule_job", {
      name: "merge",
      prompt: "Merge PR 59.",
      delay: "5m",
      skip_if_late: "2m",
    });

    assert.equal(
      await run("list_scheduled_jobs", {}),
      [
        "merge · 16:05 (in 5m) · skip if 2m late · Merge PR 59.",
        "ping · 16:30 (in 30m) · every 30m · Ping.",
      ].join("\n"),
    );
  });

  test("cancels a pending job by name", async () => {
    const { scheduler, run } = register();
    await run("schedule_job", { name: "ping", prompt: "Ping.", every: "30m" });

    assert.equal(await run("cancel_scheduled_job", { name: "ping" }), "Cancelled ping.");
    assert.deepEqual(scheduler.pending(), []);
    await assert.rejects(run("cancel_scheduled_job", { name: "ping" }), /No pending job/);
  });
});
