import { randomUUID } from "node:crypto";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatScheduleDuration, formatScheduleTime } from "./time.ts";

/** Custom entry type that saves job snapshots in the session. The last snapshot of a job wins. */
export const SCHEDULE_JOB_ENTRY = "schedule-job";

/** Custom message type that brings due jobs into the conversation. */
export const SCHEDULE_DUE_MESSAGE = "schedule-due";

/** Pending jobs one session can have at once. */
export const MAX_PENDING_JOBS = 20;

/** Shortest repeat interval, so a repeating job cannot keep the model busy without a pause. */
export const MIN_REPEAT_MS = 60_000;

/** Furthest ahead a job can run. */
export const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Longest single timer. Node's timers stop while the computer sleeps, so a long timer would fire
 * late after a sleep. Short timers check the clock again soon after the computer wakes up.
 */
const MAX_TIMER_MS = 60_000;

/** Time between checks while Pi is busy without an agent run, such as during compaction. */
const IDLE_CHECK_MS = 1000;

/** A job that runs this much after its time is reported as late. */
const LATE_AFTER_MS = 60_000;

const JOB_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type ScheduledJobStatus = "pending" | "done" | "skipped" | "cancelled";

/** One scheduled prompt. Saved in the session with `pi.appendEntry`. */
export interface ScheduledJob {
  /** Session that owns the job. A forked session copies entries but not jobs. */
  sessionId: string;
  id: string;
  name: string;
  prompt: string;
  createdAt: number;
  /** When the job runs next. */
  dueAt: number;
  /** Repeat interval in milliseconds. Missing for a job that runs once. */
  every?: number;
  /**
   * Longest time in milliseconds a run may start after its time, because Pi was closed or busy.
   * A later run is skipped. Missing when a run may start any time later.
   */
  skipIfLate?: number;
  status: ScheduledJobStatus;
  runs: number;
  lastRunAt?: number;
}

/** One job in a due message, as it was when it ran or was skipped. */
export interface DueJob {
  name: string;
  prompt: string;
  dueAt: number;
  /** When the job ran, or would have run if it was skipped. */
  ranAt: number;
  every?: number;
  /** When a repeating job runs again. */
  nextAt?: number;
  skipIfLate?: number;
  /** The run started too late for `skipIfLate`, so it did not run. */
  skipped?: boolean;
}

/** Details of a due message, for its renderer. Not sent to the model. */
export interface ScheduleDueDetails {
  jobs: DueJob[];
}

export interface NewScheduledJob {
  name: string;
  prompt: string;
  dueAt: number;
  every?: number;
  skipIfLate?: number;
}

/** Whether a due job ran late enough to say so. */
export function isLateJob(job: DueJob): boolean {
  return job.ranAt - job.dueAt >= LATE_AFTER_MS;
}

/** What the model reads when a job is due or skipped. */
function dueJobText(job: DueJob): string {
  const repeat =
    job.every && job.nextAt
      ? `It repeats every ${formatScheduleDuration(job.every)}. The next run is at ${formatScheduleTime(job.nextAt, job.ranAt)}. Keep it unless the user asks you to cancel it.`
      : undefined;
  if (job.skipped) {
    // The prompt is left out, so the model is not tempted to do the skipped work anyway.
    const limit = formatScheduleDuration(job.skipIfLate ?? 0);
    const late = formatScheduleDuration(job.ranAt - job.dueAt, "down");
    return [
      `Scheduled job ${job.name} was skipped. It was due at ${formatScheduleTime(job.dueAt, job.ranAt)}, but it could only start ${late} late, and it may start at most ${limit} late. Do not do it now unless the user asks.`,
      ...(repeat ? [repeat] : []),
    ].join("\n");
  }
  const notes: string[] = [];
  if (isLateJob(job)) {
    notes.push(
      `It was due at ${formatScheduleTime(job.dueAt, job.ranAt)} and runs ${formatScheduleDuration(job.ranAt - job.dueAt, "down")} late.`,
    );
  }
  if (repeat) notes.push(repeat);
  const header = `Scheduled job ${job.name} is due. It was scheduled earlier in this conversation. Do it now.`;
  return [header, ...notes, "", job.prompt].join("\n");
}

/**
 * Keeps the session's jobs, runs them when they are due, and saves every change.
 *
 * A due job starts a turn when Pi is idle. While Pi works, due jobs wait until it settles, so a
 * job never interrupts a turn. A repeating job that was due several times while it waited runs
 * once. A run that would start later than the job's `skipIfLate` is skipped and reported
 * without starting a turn.
 */
export class JobScheduler {
  private readonly jobs = new Map<string, ScheduledJob>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private closed = false;
  private readonly pi: ExtensionAPI;
  private readonly ctx: ExtensionContext;
  readonly sessionId: string;
  /**
   * Whether this Pi runs jobs. Print and JSON modes exit after their prompt, so they save jobs
   * for the next interactive run of the session instead.
   */
  readonly runsJobs: boolean;

  // Plain fields instead of constructor parameter properties, which Node's type stripping
  // cannot run in tests.
  constructor(pi: ExtensionAPI, ctx: ExtensionContext, sessionId: string, runsJobs: boolean) {
    this.pi = pi;
    this.ctx = ctx;
    this.sessionId = sessionId;
    this.runsJobs = runsJobs;
  }

  /** Restores the session's jobs from all branches. Jobs belong to the session, not a branch. */
  restore(): void {
    for (const entry of this.ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== SCHEDULE_JOB_ENTRY) continue;
      const job = entry.data as ScheduledJob | undefined;
      if (job?.sessionId !== this.sessionId) continue;
      this.jobs.set(job.id, { ...job });
    }
  }

  /** Starts the timer. Jobs that came due while Pi was closed run as soon as Pi is idle. */
  start(): void {
    // After session_start, so Pi has finished opening the session before a job starts a turn.
    this.setTimer(0);
  }

  /** Pending jobs, the next one first. */
  pending(): ScheduledJob[] {
    return [...this.jobs.values()]
      .filter((job) => job.status === "pending")
      .toSorted((left, right) => left.dueAt - right.dueAt);
  }

  /** The pending job with this name. */
  find(name: string): ScheduledJob | undefined {
    return this.pending().find((job) => job.name === name);
  }

  /** Adds a job. Throws before saving anything if the job is invalid. */
  add(input: NewScheduledJob): ScheduledJob {
    if (this.closed) throw new Error("The scheduler is shutting down.");
    const now = Date.now();
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("A scheduled job needs a non-empty prompt.");
    if (!JOB_NAME_PATTERN.test(input.name)) {
      throw new Error(`Job name "${input.name}" must be lowercase words joined by hyphens.`);
    }
    if (this.find(input.name)) {
      throw new Error(`A pending job is already named "${input.name}". Choose another name.`);
    }
    if (this.pending().length >= MAX_PENDING_JOBS) {
      throw new Error(
        `This session already has ${MAX_PENDING_JOBS} pending jobs. Cancel one before adding another.`,
      );
    }
    if (input.dueAt <= now) throw new Error("The job's time has already passed.");
    if (input.dueAt - now > MAX_AHEAD_MS) throw new Error("A job can run at most a year ahead.");
    if (input.every !== undefined && input.every < MIN_REPEAT_MS) {
      throw new Error("A repeating job must repeat at most once a minute.");
    }
    if (input.skipIfLate !== undefined && input.skipIfLate <= 0) {
      throw new Error("skip_if_late must be longer than zero.");
    }

    const job: ScheduledJob = {
      sessionId: this.sessionId,
      id: randomUUID(),
      name: input.name,
      prompt,
      createdAt: now,
      dueAt: input.dueAt,
      ...(input.every === undefined ? {} : { every: input.every }),
      ...(input.skipIfLate === undefined ? {} : { skipIfLate: input.skipIfLate }),
      status: "pending",
      runs: 0,
    };
    this.jobs.set(job.id, job);
    this.persist(job);
    this.check();
    return job;
  }

  /** Cancels a pending job by name. */
  cancel(name: string): ScheduledJob {
    const job = this.find(name);
    if (!job) throw new Error(`No pending job is named "${name}".`);
    job.status = "cancelled";
    this.persist(job);
    this.check();
    return job;
  }

  /** Subscribes UI to job changes. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The main session started a run, so due jobs wait until it settles. */
  agentStarted(): void {
    this.busy = true;
  }

  /** The main session will not continue by itself, so due jobs can run. */
  agentSettled(): void {
    this.busy = false;
    // Pi defers sends made inside agent_settled, so check after the event instead.
    this.setTimer(0);
  }

  /** Stops the timer. Saved jobs stay pending for the next start of the session. */
  dispose(): void {
    this.closed = true;
    this.clearTimer();
    this.listeners.clear();
  }

  private check(): void {
    this.clearTimer();
    if (this.closed || !this.runsJobs) return;
    const now = Date.now();
    const due = this.pending().filter((job) => job.dueAt <= now);
    if (due.length && !this.busy) {
      // Compaction and branch summaries can keep Pi busy without an agent run.
      if (!this.ctx.isIdle()) {
        this.setTimer(IDLE_CHECK_MS);
        return;
      }
      this.run(due, now);
    }
    // Due jobs that wait for a busy Pi need no timer: agent_settled checks again.
    const next = Math.min(
      ...this.pending()
        .filter((job) => job.dueAt > now)
        .map((job) => job.dueAt),
    );
    if (Number.isFinite(next)) this.setTimer(Math.min(next - now, MAX_TIMER_MS));
  }

  private run(due: ScheduledJob[], now: number): void {
    const items: DueJob[] = [];
    for (const job of due) {
      const skipped = job.skipIfLate !== undefined && now - job.dueAt > job.skipIfLate;
      const item: DueJob = {
        name: job.name,
        prompt: job.prompt,
        dueAt: job.dueAt,
        ranAt: now,
        ...(job.skipIfLate === undefined ? {} : { skipIfLate: job.skipIfLate }),
        ...(skipped ? { skipped } : {}),
      };
      if (!skipped) {
        job.runs++;
        job.lastRunAt = now;
      }
      if (job.every) {
        // Keep the rhythm after a short wait. After a long one, count from now.
        const next = job.dueAt + job.every;
        job.dueAt = next > now ? next : now + job.every;
        Object.assign(item, { every: job.every, nextAt: job.dueAt });
      } else {
        job.status = skipped ? "skipped" : "done";
      }
      this.persist(job);
      items.push(item);
    }
    this.pi.sendMessage<ScheduleDueDetails>(
      {
        customType: SCHEDULE_DUE_MESSAGE,
        content: items.map(dueJobText).join("\n\n---\n\n"),
        display: true,
        details: { jobs: items },
      },
      // Skipped jobs are only reported. The model reads the report with the next prompt.
      { triggerTurn: items.some((item) => !item.skipped) },
    );
  }

  private setTimer(delay: number): void {
    this.clearTimer();
    if (this.closed) return;
    this.timer = setTimeout(() => this.check(), Math.max(0, delay));
    // A waiting job must not keep Pi's process alive.
    this.timer.unref();
  }

  private clearTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private persist(job: ScheduledJob): void {
    this.pi.appendEntry(SCHEDULE_JOB_ENTRY, { ...job });
    for (const listener of this.listeners) listener();
  }
}
