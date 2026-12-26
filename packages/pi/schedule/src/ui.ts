import type {
  ExtensionAPI,
  ExtensionContext,
  MessageRenderer,
} from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text } from "@earendil-works/pi-tui";

import { isLateJob, type JobScheduler, type ScheduleDueDetails } from "./jobs.ts";
import { pickScheduledJob } from "./schedule-picker.ts";
import { formatScheduleDuration } from "./time.ts";
import type { JobSchedulerSource } from "./tools.ts";

/** Key of the next-job countdown in the footer's status line. */
export const SCHEDULE_STATUS = "schedule";

/** How often the countdown updates. It changes the text only when the shown time changes. */
const STATUS_INTERVAL_MS = 1000;

/** Draws one block per timed job or watch event in a batch. */
export const renderScheduleDueMessage: MessageRenderer<ScheduleDueDetails> = (
  message,
  options,
  theme,
) => {
  const jobs = message.details?.jobs ?? [];
  const watches = message.details?.watches ?? [];
  if (!jobs.length && !watches.length) return undefined;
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
  watches.forEach((watch, index) => {
    if (jobs.length || index > 0) box.addChild(new Spacer(1));
    const label = theme.fg("toolTitle", theme.bold("Watch"));
    box.addChild(new Text(`${label} ${watch.name} · ${watch.status}`, 0, 0));
    if (watch.prompt) box.addChild(new Text(watch.prompt, 0, 0));
    if (watch.output) box.addChild(new Text(theme.fg("muted", watch.output), 0, 0));
  });
  return box;
};

/**
 * Shows the next timed job and the first watch in the footer, with counts for the rest.
 * Hidden when no job is pending. Returns the function that removes it.
 */
export function installScheduleStatus(ctx: ExtensionContext, scheduler: JobScheduler): () => void {
  let shown: string | undefined;
  const update = () => {
    const jobs = scheduler.list();
    const [next, ...rest] = jobs.filter((job) => "dueAt" in job);
    const [watch, ...others] = jobs.filter((job) => "command" in job);
    const parts: string[] = [];
    if (next) {
      const left = next.dueAt - Date.now();
      const when = left > 0 ? `in ${formatScheduleDuration(left)}` : "due";
      parts.push(`⏰ ${next.name} ${when}${rest.length ? ` +${rest.length}` : ""}`);
    }
    if (watch) parts.push(`👀 ${watch.name}${others.length ? ` +${others.length}` : ""}`);
    const text = parts.join(" · ") || undefined;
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
    description: "List or cancel scheduled jobs and command watches",
    handler: async (_args, ctx) => {
      const scheduler = getScheduler();
      if (!scheduler || !ctx.hasUI) return;
      const jobs = scheduler.list();
      if (!jobs.length) {
        ctx.ui.notify("No jobs are scheduled.", "info");
        return;
      }
      const job = await pickScheduledJob(ctx, jobs);
      // A job can finish or be replaced while either dialog is open.
      if (!job || scheduler.find(job.name)?.id !== job.id) return;
      let message = job.prompt;
      if (ctx.mode === "tui") {
        if ("command" in job) message = "This stops the command and discards pending output.";
        else if (job.every) message = "This cancels all future runs of this job.";
        else message = "This prompt will not run.";
      }
      const confirmed = await ctx.ui.confirm(`Cancel ${job.name}?`, message);
      if (!confirmed || scheduler.find(job.name)?.id !== job.id) return;
      scheduler.cancel(job.name);
      ctx.ui.notify(`Cancelled ${job.name}.`, "info");
    },
  });
}
