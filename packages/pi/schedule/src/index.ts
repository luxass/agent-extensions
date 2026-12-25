import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { JobScheduler, SCHEDULE_DUE_MESSAGE } from "./jobs.ts";
import { registerScheduleTools } from "./tools.ts";
import { installScheduleStatus, registerScheduleCommand, renderScheduleDueMessage } from "./ui.ts";

/** Pi entry point for @luxass/pi-schedule. */
export default function piSchedule(pi: ExtensionAPI): void {
  let scheduler: JobScheduler | undefined;
  let removeStatus: (() => void) | undefined;

  function stop(): Promise<void> | undefined {
    removeStatus?.();
    removeStatus = undefined;
    const current = scheduler;
    scheduler = undefined;
    return current?.dispose();
  }

  pi.registerMessageRenderer(SCHEDULE_DUE_MESSAGE, renderScheduleDueMessage);

  // Registered here, not in session_start: on /reload Pi redraws the chat before session_start,
  // and it can only draw the calls of tools it already knows.
  registerScheduleTools(pi, () => scheduler);
  registerScheduleCommand(pi, () => scheduler);

  // /new, /resume, /fork, and /reload load a new runtime, so this runs again for each session.
  pi.on("session_start", async (_event, ctx) => {
    await stop();
    // Print and JSON modes exit after their prompt. Their jobs run in the next interactive run.
    scheduler = new JobScheduler(pi, ctx, ctx.sessionManager.getSessionId(), ctx.hasUI);
    scheduler.restore();
    if (ctx.hasUI) removeStatus = installScheduleStatus(ctx, scheduler);
    scheduler.start();
  });

  pi.on("agent_start", () => scheduler?.agentStarted());
  pi.on("agent_settled", () => scheduler?.agentSettled());
  pi.on("session_shutdown", () => stop());
}
