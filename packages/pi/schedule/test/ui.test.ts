import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { JobScheduler } from "../src/jobs.ts";
import { installScheduleStatus, registerScheduleCommand, SCHEDULE_STATUS } from "../src/ui.ts";
import { createFakeHost, FAKE_SESSION_ID, type FakeHost, installFakeBash } from "./fake-host.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** 16:00 local time on 2026-12-03. Mock timers start the clock here. */
const START = new Date(2026, 11, 3, 16, 0, 0).getTime();

function createScheduler(host: FakeHost): JobScheduler {
  const scheduler = new JobScheduler(host.pi, host.ctx, FAKE_SESSION_ID, true);
  scheduler.start();
  mock.timers.tick(0);
  return scheduler;
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
});

afterEach(() => {
  mock.timers.reset();
});

describe("installScheduleStatus", () => {
  test("shows the next job, counts down, and hides when no job is pending", () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    installScheduleStatus(host.ctx, scheduler);
    assert.equal(host.statuses.get(SCHEDULE_STATUS), undefined);

    scheduler.add({ name: "later", prompt: "Later.", dueAt: START + 20 * MINUTE });
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + 2 * MINUTE });
    assert.equal(host.statuses.get(SCHEDULE_STATUS), "⏰ check-ci in 2m +1");

    mock.timers.tick(MINUTE + 30 * SECOND);
    assert.equal(host.statuses.get(SCHEDULE_STATUS), "⏰ check-ci in 30s +1");

    scheduler.cancel("later");
    mock.timers.tick(30 * SECOND);
    assert.equal(host.statuses.get(SCHEDULE_STATUS), undefined);
  });

  test("clears the status when removed", () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    const remove = installScheduleStatus(host.ctx, scheduler);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    remove();
    assert.equal(host.statuses.get(SCHEDULE_STATUS), undefined);
    scheduler.add({ name: "other", prompt: "Other.", dueAt: START + MINUTE });
    assert.equal(host.statuses.get(SCHEDULE_STATUS), undefined);
  });
});

describe("/schedule", () => {
  interface Dialogs {
    choose: (options: string[]) => string | undefined;
    confirm: () => boolean;
  }

  /** Runs `/schedule` with scripted answers. Returns the notifications it showed. */
  async function runCommand(host: FakeHost, scheduler: JobScheduler, dialogs: Dialogs) {
    registerScheduleCommand(host.pi, () => scheduler);
    const notifications: string[] = [];
    const ctx = {
      hasUI: true,
      ui: {
        select: async (_title: string, options: string[]) => dialogs.choose(options),
        confirm: async () => dialogs.confirm(),
        notify: (message: string) => notifications.push(message),
      },
    };
    await host.commands.get("schedule")?.handler("", ctx as unknown as ExtensionCommandContext);
    return notifications;
  }

  test("says so when no job is scheduled", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    const notifications = await runCommand(host, scheduler, {
      choose: () => assert.fail("no list expected"),
      confirm: () => assert.fail("no confirmation expected"),
    });
    assert.deepEqual(notifications, ["No jobs are scheduled."]);
  });

  test("cancels the chosen job after confirmation", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });
    scheduler.add({ name: "ping", prompt: "Ping.", dueAt: START + 2 * MINUTE, every: MINUTE });

    const notifications = await runCommand(host, scheduler, {
      choose: (options) => options.find((option) => option.startsWith("ping ·")),
      confirm: () => true,
    });

    assert.deepEqual(notifications, ["Cancelled ping."]);
    assert.deepEqual(
      scheduler.pending().map((job) => job.name),
      ["check-ci"],
    );
  });

  test("shows watches alongside timers in the footer and cancels one from /schedule", async () => {
    const host = createFakeHost();
    const calls = installFakeBash(host);
    const scheduler = createScheduler(host);
    const remove = installScheduleStatus(host.ctx, scheduler);
    const request = {
      name: "ci",
      command: "gh pr checks 57 --watch",
      prompt: "Report CI.",
      timeout: 30 * MINUTE,
      trigger: "exit",
    } as const;
    await scheduler.watch(request, host.toolContext);
    assert.equal(host.statuses.get(SCHEDULE_STATUS), "👀 ci");
    scheduler.add({ name: "later", prompt: "Later.", dueAt: START + 10 * MINUTE });
    assert.equal(host.statuses.get(SCHEDULE_STATUS), "⏰ later in 10m · 👀 ci");

    const messages = await runCommand(host, scheduler, {
      choose: (options) => options.find((option) => option.startsWith("ci · watch exit")),
      confirm: () => true,
    });
    assert.deepEqual(messages, ["Cancelled ci."]);
    assert.equal(calls[0]?.signal?.aborted, true);
    assert.equal(host.statuses.get(SCHEDULE_STATUS), "⏰ later in 10m");
    remove();
  });

  test("keeps the job when the confirmation is declined", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    await runCommand(host, scheduler, { choose: (options) => options[0], confirm: () => false });
    assert.equal(scheduler.pending().length, 1);
  });

  test("does not cancel a new job that took the name while the dialog was open", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    await runCommand(host, scheduler, {
      choose: (options) => options[0],
      confirm: () => {
        // The chosen job runs, and the model schedules a new one with the same name.
        mock.timers.tick(MINUTE);
        scheduler.add({ name: "check-ci", prompt: "Check CI again.", dueAt: Date.now() + MINUTE });
        return true;
      },
    });

    assert.deepEqual(
      scheduler.pending().map((job) => job.prompt),
      ["Check CI again."],
    );
  });
});
