import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { JobScheduler, MAX_PENDING_JOBS, type NewScheduledJob } from "../src/jobs.ts";
import {
  createFakeHost,
  FAKE_SESSION_ID,
  jobEntry,
  savedJobs,
  type FakeEntry,
  type FakeHost,
} from "./fake-host.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 16:00 local time on 2026-12-03. Mock timers start the clock here. */
const START = new Date(2026, 11, 3, 16, 0, 0).getTime();

interface Started {
  host: FakeHost;
  scheduler: JobScheduler;
}

/** Opens a session the way index.ts does: restore saved jobs, then start the timer. */
function startScheduler(options: { entries?: FakeEntry[]; runsJobs?: boolean } = {}): Started {
  const host = createFakeHost(options.entries);
  const scheduler = new JobScheduler(host.pi, host.ctx, FAKE_SESSION_ID, options.runsJobs ?? true);
  scheduler.restore();
  scheduler.start();
  mock.timers.tick(0);
  return { host, scheduler };
}

function job(overrides: Partial<NewScheduledJob> = {}): NewScheduledJob {
  return { name: "check-ci", prompt: "Check CI.", dueAt: Date.now() + 5 * MINUTE, ...overrides };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
});

afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
});

describe("adding jobs", () => {
  test("saves a pending job and lists pending jobs, the next one first", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "later", dueAt: START + HOUR }));
    scheduler.add(job({ name: "sooner", dueAt: START + MINUTE }));

    assert.deepEqual(
      scheduler.pending().map((item) => item.name),
      ["sooner", "later"],
    );
    assert.deepEqual(
      savedJobs(host).map((item) => [item.name, item.status]),
      [
        ["later", "pending"],
        ["sooner", "pending"],
      ],
    );
  });

  test("trims the prompt and keeps every and skipIfLate", () => {
    const { scheduler } = startScheduler();
    const added = scheduler.add(
      job({ prompt: "  Check CI.\n", every: 10 * MINUTE, skipIfLate: MINUTE }),
    );
    assert.equal(added.prompt, "Check CI.");
    assert.equal(added.every, 10 * MINUTE);
    assert.equal(added.skipIfLate, MINUTE);
  });

  test("rejects invalid jobs before saving anything", () => {
    const { host, scheduler } = startScheduler();
    const invalid: [Partial<NewScheduledJob>, RegExp][] = [
      [{ prompt: "   " }, /non-empty prompt/],
      [{ name: "Check CI" }, /lowercase words joined by hyphens/],
      [{ name: "check--ci" }, /lowercase words joined by hyphens/],
      [{ dueAt: START }, /already passed/],
      [{ dueAt: START + 367 * DAY }, /at most a year ahead/],
      [{ every: 30 * SECOND }, /at most once a minute/],
      [{ skipIfLate: 0 }, /longer than zero/],
    ];
    for (const [overrides, message] of invalid) {
      assert.throws(() => scheduler.add(job(overrides)), message);
    }
    assert.deepEqual(host.entries, []);
  });

  test("rejects a second pending job with the same name, and allows it again after cancel", () => {
    const { scheduler } = startScheduler();
    scheduler.add(job());
    assert.throws(() => scheduler.add(job()), /already named "check-ci"/);
    scheduler.cancel("check-ci");
    assert.doesNotThrow(() => scheduler.add(job()));
  });

  test(`allows at most ${MAX_PENDING_JOBS} pending jobs`, () => {
    const { scheduler } = startScheduler();
    for (let index = 0; index < MAX_PENDING_JOBS; index++) {
      scheduler.add(job({ name: `job-${index}` }));
    }
    assert.throws(() => scheduler.add(job({ name: "one-more" })), /already has 20 pending jobs/);
  });
});

describe("running jobs", () => {
  test("runs a job at its time and not before", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + 5 * MINUTE }));

    mock.timers.tick(5 * MINUTE - 1);
    assert.equal(host.sent.length, 0);

    mock.timers.tick(1);
    assert.equal(host.sent.length, 1);
    const [message] = host.sent;
    assert.equal(message?.customType, "schedule-due");
    assert.equal(message?.triggerTurn, true);
    assert.match(message?.content ?? "", /^Scheduled job check-ci is due\./);
    assert.match(message?.content ?? "", /\n\nCheck CI\.$/);
    assert.doesNotMatch(message?.content ?? "", /late/);
    assert.deepEqual(scheduler.pending(), []);
    assert.equal(savedJobs(host).at(-1)?.status, "done");
    assert.equal(savedJobs(host).at(-1)?.runs, 1);
  });

  test("runs a job that is hours ahead on time", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + 3 * HOUR }));

    mock.timers.tick(3 * HOUR - SECOND);
    assert.equal(host.sent.length, 0);
    mock.timers.tick(SECOND);
    assert.equal(host.sent.length, 1);
  });

  test("checks the clock at least once a minute, so a job is on time after the computer sleeps", () => {
    // Mock timers move timers with the clock, so they cannot act out sleep. Node's timers stop
    // while the computer sleeps, so a long timer would fire late. Short timers bound the delay.
    const { scheduler } = startScheduler();
    const timeouts = mock.method(globalThis, "setTimeout");
    scheduler.add(job({ dueAt: START + 30 * DAY }));
    // One tick runs only the timers queued before it, so tick a minute at a time.
    for (let minute = 0; minute < 5; minute++) mock.timers.tick(MINUTE);

    const delays = timeouts.mock.calls.map((call) => call.arguments[1]);
    assert.ok(delays.length >= 5, `expected a check each minute, got ${delays.length}`);
    for (const delay of delays) assert.ok(typeof delay === "number" && delay <= MINUTE, `${delay}`);
  });

  test("sends jobs that are due together in one message", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "first", prompt: "First.", dueAt: START + MINUTE }));
    scheduler.add(job({ name: "second", prompt: "Second.", dueAt: START + MINUTE }));

    mock.timers.tick(MINUTE);
    assert.equal(host.sent.length, 1);
    assert.deepEqual(
      host.sent[0]?.details.jobs.map((item) => item.name),
      ["first", "second"],
    );
    assert.match(host.sent[0]?.content ?? "", /First\.\n\n---\n\nScheduled job second/);
  });

  test("waits while Pi works and runs once Pi settles", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    scheduler.agentStarted();

    mock.timers.tick(2 * MINUTE + 15 * SECOND);
    assert.equal(host.sent.length, 0);

    scheduler.agentSettled();
    mock.timers.tick(0);
    assert.equal(host.sent.length, 1);
    // 75 seconds late. Time that has passed rounds down.
    assert.match(host.sent[0]?.content ?? "", /It was due at 16:01 and runs 1m late./);
  });

  test("checks again every second while Pi is busy without an agent run", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    host.idle = false;

    mock.timers.tick(MINUTE + 5 * SECOND);
    assert.equal(host.sent.length, 0);

    host.idle = true;
    mock.timers.tick(SECOND);
    assert.equal(host.sent.length, 1);
  });

  test("runs a repeating job on its rhythm and keeps it pending", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));

    mock.timers.tick(MINUTE);
    mock.timers.tick(MINUTE);
    assert.equal(host.sent.length, 2);
    assert.equal(scheduler.pending()[0]?.dueAt, START + 3 * MINUTE);
    assert.equal(scheduler.pending()[0]?.runs, 2);
  });

  test("keeps the rhythm of a repeating job after a short wait", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(MINUTE + 20 * SECOND);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent.length, 1);
    assert.equal(scheduler.pending()[0]?.dueAt, START + 2 * MINUTE);
  });

  test("runs a repeating job once after a long wait, then counts from now", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(3 * MINUTE + 30 * SECOND);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent.length, 1);
    assert.equal(scheduler.pending()[0]?.dueAt, Date.now() + MINUTE);
  });

  test("tells the model to keep a repeating job unless the user cancels it", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: 10 * MINUTE }));
    mock.timers.tick(MINUTE);

    const content = host.sent[0]?.content ?? "";
    assert.match(content, /It repeats every 10m\. The next run is at 16:11\./);
    assert.match(content, /Keep it unless the user asks you to cancel it\./);
    assert.doesNotMatch(content, /cancel_scheduled_job/);
  });

  test("does not run a cancelled job", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    scheduler.cancel("check-ci");

    mock.timers.tick(2 * MINUTE);
    assert.equal(host.sent.length, 0);
    assert.equal(savedJobs(host).at(-1)?.status, "cancelled");
    assert.throws(() => scheduler.cancel("check-ci"), /No pending job is named "check-ci"/);
  });

  test("stops running jobs after dispose", async () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    await scheduler.dispose();

    mock.timers.tick(2 * MINUTE);
    assert.equal(host.sent.length, 0);
    assert.throws(() => scheduler.add(job({ name: "after" })), /shutting down/);
  });

  test("tells subscribers about every change until they unsubscribe", () => {
    const { scheduler } = startScheduler();
    let changes = 0;
    const unsubscribe = scheduler.subscribe(() => changes++);

    scheduler.add(job({ dueAt: START + MINUTE }));
    mock.timers.tick(MINUTE);
    assert.equal(changes, 2);

    unsubscribe();
    scheduler.add(job({ name: "other" }));
    assert.equal(changes, 2);
  });
});

describe("skip_if_late", () => {
  test("skips a run that would start too late, without starting a turn", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ prompt: "Merge PR 59.", dueAt: START + MINUTE, skipIfLate: MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(3 * MINUTE);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent.length, 1);
    const [message] = host.sent;
    assert.equal(message?.triggerTurn, false);
    assert.equal(message?.details.jobs[0]?.skipped, true);
    assert.match(message?.content ?? "", /^Scheduled job check-ci was skipped\./);
    assert.match(message?.content ?? "", /only start 2m late, and it may start at most 1m late/);
    assert.doesNotMatch(message?.content ?? "", /Merge PR 59/);
    assert.deepEqual(scheduler.pending(), []);
    assert.equal(savedJobs(host).at(-1)?.status, "skipped");
    assert.equal(savedJobs(host).at(-1)?.runs, 0);
  });

  test("runs a late job that is within its limit", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, skipIfLate: 5 * MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(3 * MINUTE);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent[0]?.triggerTurn, true);
    assert.equal(host.sent[0]?.details.jobs[0]?.skipped, undefined);
    assert.equal(savedJobs(host).at(-1)?.status, "done");
  });

  test("skips one run of a repeating job and keeps the job", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: 10 * MINUTE, skipIfLate: MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(4 * MINUTE);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent[0]?.details.jobs[0]?.skipped, true);
    const [pending] = scheduler.pending();
    assert.equal(pending?.dueAt, START + 11 * MINUTE);
    assert.equal(pending?.runs, 0);

    // The clock is at 16:04, and the next run is at 16:11.
    mock.timers.tick(7 * MINUTE - 1);
    assert.equal(host.sent.length, 1);
    mock.timers.tick(1);
    assert.equal(host.sent.length, 2);
    assert.equal(host.sent[1]?.triggerTurn, true);
  });

  test("starts a turn when a skipped job and a running job are due together", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "strict", dueAt: START + MINUTE, skipIfLate: MINUTE }));
    scheduler.add(job({ name: "relaxed", dueAt: START + MINUTE }));
    scheduler.agentStarted();
    mock.timers.tick(3 * MINUTE);
    scheduler.agentSettled();
    mock.timers.tick(0);

    assert.equal(host.sent.length, 1);
    assert.equal(host.sent[0]?.triggerTurn, true);
    assert.deepEqual(
      host.sent[0]?.details.jobs.map((item) => [item.name, item.skipped ?? false]),
      [
        ["strict", true],
        ["relaxed", false],
      ],
    );
  });
});

describe("saved jobs", () => {
  test("restores the latest snapshot of this session's jobs only", () => {
    const { scheduler } = startScheduler({
      entries: [
        jobEntry({ id: "cancelled", dueAt: START + HOUR }),
        jobEntry({ id: "cancelled", dueAt: START + HOUR, status: "cancelled" }),
        jobEntry({ id: "other-session", dueAt: START + HOUR, sessionId: "session-2" }),
        jobEntry({ id: "kept", dueAt: START + HOUR }),
        { type: "custom", customType: "something-else", data: { sessionId: FAKE_SESSION_ID } },
      ],
    });

    assert.deepEqual(
      scheduler.pending().map((item) => item.name),
      ["kept"],
    );
  });

  test("runs a job that came due while Pi was closed once, and says how late it is", () => {
    const { host } = startScheduler({
      entries: [jobEntry({ id: "tea", prompt: "Tea is ready.", dueAt: START - 5 * MINUTE })],
    });

    assert.equal(host.sent.length, 1);
    assert.match(host.sent[0]?.content ?? "", /It was due at 15:55 and runs 5m late\./);
    mock.timers.tick(HOUR);
    assert.equal(host.sent.length, 1);
  });

  test("skips a job that came due while Pi was closed when it is past its limit", () => {
    const { host } = startScheduler({
      entries: [jobEntry({ id: "merge", dueAt: START - 5 * MINUTE, skipIfLate: MINUTE })],
    });

    assert.equal(host.sent[0]?.triggerTurn, false);
    assert.equal(host.sent[0]?.details.jobs[0]?.skipped, true);
  });

  test("saves jobs but does not run them when Pi does not run jobs", () => {
    const { host, scheduler } = startScheduler({ runsJobs: false });
    scheduler.add(job({ dueAt: START + MINUTE }));

    mock.timers.tick(HOUR);
    assert.equal(host.sent.length, 0);
    assert.equal(scheduler.pending().length, 1);
    assert.equal(savedJobs(host).length, 1);
  });
});
