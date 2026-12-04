import type {
  ExtensionAPI,
  ExtensionContext,
  MessageRenderer,
} from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text } from "@earendil-works/pi-tui";

import { isLateJob, type JobScheduler, type ScheduleDueDetails } from "./jobs.ts";
import { formatScheduleDuration } from "./time.ts";
import { scheduledJobLine, type JobSchedulerSource } from "./tools.ts";

/** Key of the next-job countdown in the footer's status line. */
export const SCHEDULE_STATUS = "schedule";

/** How often the countdown updates. It changes the text only when the shown time changes. */
const STATUS_INTERVAL_MS = 1000;

/** Draws a due message as one block per job: its name, when it ran or was skipped, and its prompt. */
export const renderScheduleDueMessage: MessageRenderer<ScheduleDueDetails> = (
  message,
  options,
  theme,
) => {
  const jobs = message.details?.jobs ?? [];
  if (!jobs.length) return undefined;
  const box = new Box(options.outputPad, 1, (text) => theme.bg("customMessageBg", text));
  jobs.forEach((job, index) => {
    if (index > 0) box.addChild(new Spacer(1));
    const late = job.skipped || isLateJob(job);
    const notes = [
      ...(late ? [`${formatScheduleDuration(job.ranAt - job.dueAt, "down")} late`] : []),
      ...(job.skipped && job.skipIfLate ? [`limit ${formatScheduleDuration(job.skipIfLate)}`] : []),
      ...(job.every ? [`every ${formatScheduleDuration(job.every)}`] : []),
    ];
    const label = job.skipped
      ? theme.fg("warning", theme.bold("Skipped"))
      : theme.fg("toolTitle", theme.bold("Scheduled"));
    const suffix = notes.length ? theme.fg("muted", ` · ${notes.join(" · ")}`) : "";
    box.addChild(new Text(`${label} ${job.name}${suffix}`, 0, 0));
    box.addChild(new Text(theme.fg(job.skipped ? "muted" : "text", job.prompt), 0, 0));
  });
  return box;
};

/**
 * Shows the next job in the footer's status line, for example `⏰ check-ci in 12m`, with the
 * number of further jobs. Hidden when no job is pending. Returns the function that removes it.
 */
export function installScheduleStatus(ctx: ExtensionContext, scheduler: JobScheduler): () => void {
  let shown: string | undefined;
  const update = () => {
    const [next, ...rest] = scheduler.pending();
    let text: string | undefined;
    if (next) {
      const left = next.dueAt - Date.now();
      const when = left > 0 ? `in ${formatScheduleDuration(left)}` : "due";
      text = `⏰ ${next.name} ${when}${rest.length ? ` +${rest.length}` : ""}`;
    }
    if (text === shown) return;
    shown = text;
    ctx.ui.setStatus(SCHEDULE_STATUS, text);
  };
  const unsubscribe = scheduler.subscribe(update);
  const timer = setInterval(update, STATUS_INTERVAL_MS);
  timer.unref();
  update();
  return () => {
    clearInterval(timer);
    unsubscribe();
    ctx.ui.setStatus(SCHEDULE_STATUS, undefined);
  };
}

/** Registers `/schedule`, which lists pending jobs and cancels the one you choose. */
export function registerScheduleCommand(pi: ExtensionAPI, getScheduler: JobSchedulerSource): void {
  pi.registerCommand("schedule", {
    description: "Show scheduled jobs and cancel one",
    handler: async (_args, ctx) => {
      const scheduler = getScheduler();
      if (!scheduler || !ctx.hasUI) return;
      const jobs = scheduler.pending();
      if (!jobs.length) {
        ctx.ui.notify("No jobs are scheduled.", "info");
        return;
      }
      const now = Date.now();
      const lines = jobs.map((job) => scheduledJobLine(job, now));
      const choice = await ctx.ui.select("Scheduled jobs · choose one to cancel", lines);
      const job = choice === undefined ? undefined : jobs[lines.indexOf(choice)];
      if (!job) return;
      const confirmed = await ctx.ui.confirm(`Cancel ${job.name}?`, job.prompt);
      // The job can run or be cancelled while the dialog is open.
      if (!confirmed || scheduler.find(job.name)?.id !== job.id) return;
      scheduler.cancel(job.name);
      ctx.ui.notify(`Cancelled ${job.name}.`, "info");
    },
  });
}
