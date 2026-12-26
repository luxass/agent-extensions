import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  vi.advanceTimersByTime(0);
  return { host, scheduler };
}

function job(overrides: Partial<NewScheduledJob> = {}): NewScheduledJob {
  return { name: "check-ci", prompt: "Check CI.", dueAt: Date.now() + 5 * MINUTE, ...overrides };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    now: START,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("adding jobs", () => {
  it("saves a pending job and lists pending jobs, the next one first", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "later", dueAt: START + HOUR }));
    scheduler.add(job({ name: "sooner", dueAt: START + MINUTE }));

    expect(scheduler.pending().map((item) => item.name)).toStrictEqual(["sooner", "later"]);
    expect(savedJobs(host).map((item) => [item.name, item.status])).toStrictEqual([
      ["later", "pending"],
      ["sooner", "pending"],
    ]);
  });

  it("trims the prompt and keeps every and skipIfLate", () => {
    const { scheduler } = startScheduler();
    const added = scheduler.add(
      job({ prompt: "  Check CI.\n", every: 10 * MINUTE, skipIfLate: MINUTE }),
    );
    expect(added.prompt).toBe("Check CI.");
    expect(added.every).toBe(10 * MINUTE);
    expect(added.skipIfLate).toBe(MINUTE);
  });

  it("rejects invalid jobs before saving anything", () => {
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
      expect(() => scheduler.add(job(overrides))).toThrow(message);
    }
    expect(host.entries).toStrictEqual([]);
  });

  it("rejects a second pending job with the same name, and allows it again after cancel", () => {
    const { scheduler } = startScheduler();
    scheduler.add(job());
    expect(() => scheduler.add(job())).toThrow(/already named "check-ci"/);
    scheduler.cancel("check-ci");
    expect(() => scheduler.add(job())).not.toThrow();
  });

  it(`allows at most ${MAX_PENDING_JOBS} pending jobs`, () => {
    const { scheduler } = startScheduler();
    for (let index = 0; index < MAX_PENDING_JOBS; index++) {
      scheduler.add(job({ name: `job-${index}` }));
    }
    expect(() => scheduler.add(job({ name: "one-more" }))).toThrow(/already has 20 pending jobs/);
  });
});

describe("running jobs", () => {
  it("runs a job at its time and not before", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + 5 * MINUTE }));

    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(host.sent).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(host.sent).toHaveLength(1);
    const [message] = host.sent;
    expect(message?.customType).toBe("schedule-due");
    expect(message?.triggerTurn).toBe(true);
    expect(message?.content ?? "").toMatch(/^Scheduled job check-ci is due\./);
    expect(message?.content ?? "").toMatch(/\n\nCheck CI\.$/);
    expect(message?.content ?? "").not.toMatch(/late/);
    expect(scheduler.pending()).toStrictEqual([]);
    expect(savedJobs(host).at(-1)?.status).toBe("done");
    expect(savedJobs(host).at(-1)?.runs).toBe(1);
  });

  it("runs a job that is hours ahead on time", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + 3 * HOUR }));

    vi.advanceTimersByTime(3 * HOUR - SECOND);
    expect(host.sent).toHaveLength(0);
    vi.advanceTimersByTime(SECOND);
    expect(host.sent).toHaveLength(1);
  });

  it("checks the clock at least once a minute, so a job is on time after the computer sleeps", () => {
    // Mock timers move timers with the clock, so they cannot act out sleep. Node's timers stop
    // while the computer sleeps, so a long timer would fire late. Short timers bound the delay.
    const { scheduler } = startScheduler();
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    scheduler.add(job({ dueAt: START + 30 * DAY }));
    vi.advanceTimersByTime(5 * MINUTE);

    const delays = timeouts.mock.calls.map((call) => call[1]);
    expect(
      delays.length,
      `expected a check each minute, got ${delays.length}`,
    ).toBeGreaterThanOrEqual(5);
    for (const delay of delays)
      expect(typeof delay === "number" && delay <= MINUTE, `${delay}`).toBeTruthy();
  });

  it("sends jobs that are due together in one message", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "first", prompt: "First.", dueAt: START + MINUTE }));
    scheduler.add(job({ name: "second", prompt: "Second.", dueAt: START + MINUTE }));

    vi.advanceTimersByTime(MINUTE);
    expect(host.sent).toHaveLength(1);
    expect(host.sent[0]?.details.jobs.map((item) => item.name)).toStrictEqual(["first", "second"]);
    expect(host.sent[0]?.content ?? "").toMatch(/First\.\n\n---\n\nScheduled job second/);
  });

  it("waits while Pi works and runs once Pi settles", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    scheduler.agentStarted();

    vi.advanceTimersByTime(2 * MINUTE + 15 * SECOND);
    expect(host.sent).toHaveLength(0);

    scheduler.agentSettled();
    vi.advanceTimersByTime(0);
    expect(host.sent).toHaveLength(1);
    // 75 seconds late. Time that has passed rounds down.
    expect(host.sent[0]?.content ?? "").toMatch(/It was due at 16:01 and runs 1m late./);
  });

  it("checks again every second while Pi is busy without an agent run", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    host.idle = false;

    vi.advanceTimersByTime(MINUTE + 5 * SECOND);
    expect(host.sent).toHaveLength(0);

    host.idle = true;
    vi.advanceTimersByTime(SECOND);
    expect(host.sent).toHaveLength(1);
  });

  it("runs a repeating job on its rhythm and keeps it pending", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));

    vi.advanceTimersByTime(MINUTE);
    vi.advanceTimersByTime(MINUTE);
    expect(host.sent).toHaveLength(2);
    expect(scheduler.pending()[0]?.dueAt).toBe(START + 3 * MINUTE);
    expect(scheduler.pending()[0]?.runs).toBe(2);
  });

  it("keeps the rhythm of a repeating job after a short wait", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(MINUTE + 20 * SECOND);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent).toHaveLength(1);
    expect(scheduler.pending()[0]?.dueAt).toBe(START + 2 * MINUTE);
  });

  it("runs a repeating job once after a long wait, then counts from now", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(3 * MINUTE + 30 * SECOND);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent).toHaveLength(1);
    expect(scheduler.pending()[0]?.dueAt).toBe(Date.now() + MINUTE);
  });

  it("tells the model to keep a repeating job unless the user cancels it", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: 10 * MINUTE }));
    vi.advanceTimersByTime(MINUTE);

    const content = host.sent[0]?.content ?? "";
    expect(content).toMatch(/It repeats every 10m\. The next run is at 16:11\./);
    expect(content).toMatch(/Keep it unless the user asks you to cancel it\./);
    expect(content).not.toMatch(/cancel_scheduled_job/);
  });

  it("does not run a cancelled job", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    scheduler.cancel("check-ci");

    vi.advanceTimersByTime(2 * MINUTE);
    expect(host.sent).toHaveLength(0);
    expect(savedJobs(host).at(-1)?.status).toBe("cancelled");
    expect(() => scheduler.cancel("check-ci")).toThrow(/No pending job is named "check-ci"/);
  });

  it("stops running jobs after dispose", async () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE }));
    await scheduler.dispose();

    vi.advanceTimersByTime(2 * MINUTE);
    expect(host.sent).toHaveLength(0);
    expect(() => scheduler.add(job({ name: "after" }))).toThrow(/shutting down/);
  });

  it("tells subscribers about every change until they unsubscribe", () => {
    const { scheduler } = startScheduler();
    let changes = 0;
    const unsubscribe = scheduler.subscribe(() => changes++);

    scheduler.add(job({ dueAt: START + MINUTE }));
    vi.advanceTimersByTime(MINUTE);
    expect(changes).toBe(2);

    unsubscribe();
    scheduler.add(job({ name: "other" }));
    expect(changes).toBe(2);
  });
});

describe("skip_if_late", () => {
  it("skips a run that would start too late, without starting a turn", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ prompt: "Merge PR 59.", dueAt: START + MINUTE, skipIfLate: MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(3 * MINUTE);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent).toHaveLength(1);
    const [message] = host.sent;
    expect(message?.triggerTurn).toBe(false);
    expect(message?.details.jobs[0]?.skipped).toBe(true);
    expect(message?.content ?? "").toMatch(/^Scheduled job check-ci was skipped\./);
    expect(message?.content ?? "").toMatch(/only start 2m late, and it may start at most 1m late/);
    expect(message?.content ?? "").not.toMatch(/Merge PR 59/);
    expect(scheduler.pending()).toStrictEqual([]);
    expect(savedJobs(host).at(-1)?.status).toBe("skipped");
    expect(savedJobs(host).at(-1)?.runs).toBe(0);
  });

  it("runs a late job that is within its limit", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, skipIfLate: 5 * MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(3 * MINUTE);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent[0]?.triggerTurn).toBe(true);
    expect(host.sent[0]?.details.jobs[0]?.skipped).toBeUndefined();
    expect(savedJobs(host).at(-1)?.status).toBe("done");
  });

  it("skips one run of a repeating job and keeps the job", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ dueAt: START + MINUTE, every: 10 * MINUTE, skipIfLate: MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(4 * MINUTE);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent[0]?.details.jobs[0]?.skipped).toBe(true);
    const [pending] = scheduler.pending();
    expect(pending?.dueAt).toBe(START + 11 * MINUTE);
    expect(pending?.runs).toBe(0);

    // The clock is at 16:04, and the next run is at 16:11.
    vi.advanceTimersByTime(7 * MINUTE - 1);
    expect(host.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(host.sent).toHaveLength(2);
    expect(host.sent[1]?.triggerTurn).toBe(true);
  });

  it("starts a turn when a skipped job and a running job are due together", () => {
    const { host, scheduler } = startScheduler();
    scheduler.add(job({ name: "strict", dueAt: START + MINUTE, skipIfLate: MINUTE }));
    scheduler.add(job({ name: "relaxed", dueAt: START + MINUTE }));
    scheduler.agentStarted();
    vi.advanceTimersByTime(3 * MINUTE);
    scheduler.agentSettled();
    vi.advanceTimersByTime(0);

    expect(host.sent).toHaveLength(1);
    expect(host.sent[0]?.triggerTurn).toBe(true);
    expect(
      host.sent[0]?.details.jobs.map((item) => [item.name, item.skipped ?? false]),
    ).toStrictEqual([
      ["strict", true],
      ["relaxed", false],
    ]);
  });
});

describe("saved jobs", () => {
  it("restores the latest snapshot of this session's jobs only", () => {
    const { scheduler } = startScheduler({
      entries: [
        jobEntry({ id: "cancelled", dueAt: START + HOUR }),
        jobEntry({ id: "cancelled", dueAt: START + HOUR, status: "cancelled" }),
        jobEntry({ id: "other-session", dueAt: START + HOUR, sessionId: "session-2" }),
        jobEntry({ id: "kept", dueAt: START + HOUR }),
        { type: "custom", customType: "something-else", data: { sessionId: FAKE_SESSION_ID } },
      ],
    });

    expect(scheduler.pending().map((item) => item.name)).toStrictEqual(["kept"]);
  });

  it("runs a job that came due while Pi was closed once, and says how late it is", () => {
    const { host } = startScheduler({
      entries: [jobEntry({ id: "tea", prompt: "Tea is ready.", dueAt: START - 5 * MINUTE })],
    });

    expect(host.sent).toHaveLength(1);
    expect(host.sent[0]?.content ?? "").toMatch(/It was due at 15:55 and runs 5m late\./);
    vi.advanceTimersByTime(HOUR);
    expect(host.sent).toHaveLength(1);
  });

  it("skips a job that came due while Pi was closed when it is past its limit", () => {
    const { host } = startScheduler({
      entries: [jobEntry({ id: "merge", dueAt: START - 5 * MINUTE, skipIfLate: MINUTE })],
    });

    expect(host.sent[0]?.triggerTurn).toBe(false);
    expect(host.sent[0]?.details.jobs[0]?.skipped).toBe(true);
  });

  it("saves jobs but does not run them when Pi does not run jobs", () => {
    const { host, scheduler } = startScheduler({ runsJobs: false });
    scheduler.add(job({ dueAt: START + MINUTE }));

    vi.advanceTimersByTime(HOUR);
    expect(host.sent).toHaveLength(0);
    expect(scheduler.pending()).toHaveLength(1);
    expect(savedJobs(host)).toHaveLength(1);
  });
});
