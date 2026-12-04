import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { JobScheduler, ScheduledJob } from "./jobs.ts";
import {
  formatScheduleDue,
  formatScheduleDuration,
  parseScheduleDuration,
  parseScheduleTime,
} from "./time.ts";

/**
 * Gives the session's scheduler, or nothing before a session has started. The tools are registered
 * in the extension's default function, where no session exists yet.
 */
export type JobSchedulerSource = () => JobScheduler | undefined;

function requireScheduler(getScheduler: JobSchedulerSource): JobScheduler {
  const scheduler = getScheduler();
  if (!scheduler)
    throw new Error("Scheduled jobs are not available until the session has started.");
  return scheduler;
}

function toolResult(text: string): AgentToolResult<undefined> {
  return { content: [{ type: "text", text }], details: undefined };
}

/** One line per job: name, next run, repeat interval, and the first line of the prompt. */
export function scheduledJobLine(job: ScheduledJob, now: number): string {
  const every = job.every ? ` · every ${formatScheduleDuration(job.every)}` : "";
  const skip = job.skipIfLate ? ` · skip if ${formatScheduleDuration(job.skipIfLate)} late` : "";
  const prompt = job.prompt.split("\n")[0] ?? "";
  return `${job.name} · ${formatScheduleDue(job.dueAt, now)}${every}${skip} · ${prompt}`;
}

const scheduleParameters = Type.Object({
  name: Type.String({
    description:
      "Unique name among pending jobs: lowercase words joined by hyphens, such as check-ci.",
  }),
  prompt: Type.String({
    description:
      "What to do when the job runs. It arrives later as a new message, maybe after compaction, so make it complete on its own.",
  }),
  delay: Type.Optional(
    Type.String({ description: 'Run after this long, such as "90s", "20m", "1h30m", or "2d".' }),
  ),
  at: Type.Optional(
    Type.String({
      description:
        'Run at this local time: "18:00" for the next time the clock shows it, or "2026-12-24T09:00". Add Z or an offset for another time zone.',
    }),
  ),
  every: Type.Optional(
    Type.String({
      description:
        'Repeat at this interval, at least "1m", such as "30m". The first run is at delay or at, or one interval from now.',
    }),
  ),
  skip_if_late: Type.Optional(
    Type.String({
      description:
        'Skip a run that would start more than this long after its time because Pi was closed or busy, such as "5m". Use it for work that must not happen much later, such as a merge or a deploy. Without it, a late run still happens.',
    }),
  ),
});

/** Registers schedule_job, list_scheduled_jobs, and cancel_scheduled_job. */
export function registerScheduleTools(pi: ExtensionAPI, getScheduler: JobSchedulerSource): void {
  pi.registerTool({
    name: "schedule_job",
    label: "Schedule job",
    description:
      "Schedule a prompt to run later in this conversation, once or repeatedly. Use it only when the user asks for something to happen later or on a repeat. When the job is due, its prompt arrives as a new message and starts a turn. If you are working then, it waits until you finish. Give delay or at, every, or every with one of them.",
    promptSnippet: "Run a prompt later or on a repeat in this conversation",
    parameters: scheduleParameters,
    async execute(_toolCallId, params) {
      const scheduler = requireScheduler(getScheduler);
      const now = Date.now();
      if (params.delay !== undefined && params.at !== undefined) {
        throw new Error("Give either delay or at, not both.");
      }

      let every: number | undefined;
      if (params.every !== undefined) {
        every = parseScheduleDuration(params.every);
        if (every === undefined) {
          throw new Error(`every "${params.every}" is not a duration such as "30m" or "2h".`);
        }
      }

      let skipIfLate: number | undefined;
      if (params.skip_if_late !== undefined) {
        skipIfLate = parseScheduleDuration(params.skip_if_late);
        if (skipIfLate === undefined) {
          throw new Error(
            `skip_if_late "${params.skip_if_late}" is not a duration such as "5m" or "1h".`,
          );
        }
      }

      let dueAt: number | undefined;
      if (params.delay !== undefined) {
        const delay = parseScheduleDuration(params.delay);
        if (delay === undefined) {
          throw new Error(`delay "${params.delay}" is not a duration such as "20m" or "1h30m".`);
        }
        dueAt = now + delay;
      } else if (params.at !== undefined) {
        dueAt = parseScheduleTime(params.at, now);
        if (dueAt === undefined) {
          throw new Error(`at "${params.at}" is not a time such as "18:00" or "2026-12-24T09:00".`);
        }
      } else if (every !== undefined) {
        dueAt = now + every;
      } else {
        throw new Error("Give delay, at, or every.");
      }

      const job = scheduler.add({
        name: params.name,
        prompt: params.prompt,
        dueAt,
        every,
        skipIfLate,
      });
      const repeat = job.every ? `, then every ${formatScheduleDuration(job.every)}` : "";
      const skip = job.skipIfLate
        ? ` A run that would start more than ${formatScheduleDuration(job.skipIfLate)} late is skipped.`
        : "";
      const later = scheduler.runsJobs
        ? ""
        : " Pi is not running interactively, so the job runs when this session is next open in the terminal.";
      return toolResult(
        `Scheduled ${job.name} for ${formatScheduleDue(job.dueAt, now)}${repeat}.${skip}${later} Its prompt arrives by itself. Do not wait for it or check on it.`,
      );
    },
  });

  pi.registerTool({
    name: "list_scheduled_jobs",
    label: "Scheduled jobs",
    description: "List this session's pending scheduled jobs, the next one first.",
    parameters: Type.Object({}),
    async execute() {
      const jobs = requireScheduler(getScheduler).pending();
      if (!jobs.length) return toolResult("No jobs are scheduled.");
      const now = Date.now();
      return toolResult(jobs.map((job) => scheduledJobLine(job, now)).join("\n"));
    },
  });

  pi.registerTool({
    name: "cancel_scheduled_job",
    label: "Cancel job",
    description: "Cancel a pending scheduled job by name. A repeating job stops repeating.",
    parameters: Type.Object({
      name: Type.String({ description: "Name of the pending job." }),
    }),
    async execute(_toolCallId, params) {
      const job = requireScheduler(getScheduler).cancel(params.name);
      return toolResult(`Cancelled ${job.name}.`);
    },
  });
}
