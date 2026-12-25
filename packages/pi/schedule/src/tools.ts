import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { JobScheduler, PendingJob } from "./jobs.ts";
import {
  formatScheduleDue,
  formatScheduleDuration,
  parseScheduleDuration,
  parseScheduleTime,
} from "./time.ts";
import { WatchDeniedError } from "./watches.ts";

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

/** One line per job in the tool result and the /schedule picker. */
export function scheduledJobLine(job: PendingJob, now: number): string {
  if ("command" in job) {
    const left = formatScheduleDuration(Math.max(0, job.deadline - now));
    const match = job.match ? ` matching ${JSON.stringify(job.match)}` : "";
    return `${job.name} · watch ${job.trigger}${match} · ${left} left · ${job.command.split("\n")[0]}`;
  }
  const every = job.every ? ` · every ${formatScheduleDuration(job.every)}` : "";
  const skip = job.skipIfLate ? ` · skip if ${formatScheduleDuration(job.skipIfLate)} late` : "";
  const prompt = job.prompt.split("\n")[0] ?? "";
  return `${job.name} · ${formatScheduleDue(job.dueAt, now)}${every}${skip} · ${prompt}`;
}

const jobFields = {
  name: Type.String({
    description:
      "Unique name among pending jobs: lowercase words joined by hyphens, such as check-ci.",
  }),
  prompt: Type.String({
    description:
      "What to do when the job runs. It arrives later as a new message, maybe after compaction, so make it complete on its own.",
  }),
};

const scheduleParameters = Type.Object({
  ...jobFields,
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

const watchParameters = Type.Object({
  ...jobFields,
  command: Type.String({
    description:
      'Bash command to run once in the background, such as "gh pr checks 57 --watch --interval 15". Do not background it yourself.',
  }),
  trigger: Type.Optional(
    Type.Union([Type.Literal("exit"), Type.Literal("output")], {
      description:
        'Use "exit" (default) for one result when the command ends. Use "output" for new nonempty lines of combined stdout and stderr. Pi asks before sharing live lines because result filters run only at exit. Filter noisy streams at the source.',
    }),
  ),
  match: Type.Optional(
    Type.String({
      description: 'For "output" only: report lines containing this literal text, case-sensitive.',
    }),
  ),
  timeout: Type.Optional(
    Type.String({
      description: 'Stop after this duration, such as "15m". Default 30m, maximum 2h.',
    }),
  ),
});

/** Registers the tools that start, list, and cancel timed jobs and watches. */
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
    name: "watch_job",
    label: "Watch job",
    exposure: "model-only",
    reachesTools: () => ["bash"],
    description:
      "Run a Bash command in the background when the user asks to watch for an event or wait for completion. The prompt and result arrive when Pi is idle. Output events are grouped for 30s after the first. Each report keeps the last 4000 characters. Watches stop on timeout, cancellation, reload, or session exit.",
    promptSnippet: "Watch for command completion or new output without polling the model",
    promptGuidelines: [
      "Use watch_job instead of a repeating schedule_job when the user wants a result as soon as something finishes, such as CI. Use schedule_job for explicit times or intervals.",
    ],
    parameters: watchParameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const scheduler = requireScheduler(getScheduler);
      const timeout = parseScheduleDuration(params.timeout ?? "30m");
      if (timeout === undefined || timeout > 2 * 60 * 60 * 1000) {
        throw new Error('Give a watch timeout from 1s to 2h, such as "30m".');
      }
      const trigger = params.trigger ?? "exit";
      try {
        await scheduler.watch({ ...params, trigger, timeout }, ctx, signal);
      } catch (error) {
        if (!(error instanceof WatchDeniedError)) throw error;
        return { ...toolResult(error.message), isError: true, terminate: true };
      }
      return toolResult(
        `Started watch ${params.name} (trigger: ${trigger}, timeout: ${formatScheduleDuration(timeout)}). Results arrive automatically. Do not wait for them or check on the watch.`,
      );
    },
  });

  pi.registerTool({
    name: "list_scheduled_jobs",
    label: "Scheduled jobs",
    description:
      "List pending timed jobs, the next one first, followed by this session's command watches.",
    parameters: Type.Object({}),
    async execute() {
      const jobs = requireScheduler(getScheduler).list();
      if (!jobs.length) return toolResult("No jobs are scheduled.");
      const now = Date.now();
      return toolResult(jobs.map((job) => scheduledJobLine(job, now)).join("\n"));
    },
  });

  pi.registerTool({
    name: "cancel_scheduled_job",
    label: "Cancel job",
    description:
      "Cancel a scheduled job or watch by name. Stop the repeat or background command and discard pending watch events.",
    parameters: Type.Object({
      name: Type.String({ description: "Name of the pending job." }),
    }),
    async execute(_toolCallId, params) {
      const job = requireScheduler(getScheduler).cancel(params.name);
      return toolResult(`Cancelled ${job.name}.`);
    },
  });
}
