import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import type {
  ExtensionCommandContext,
  KeybindingsManager,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  stripTerminalSequences,
  type TUI,
  visibleWidth,
} from "@earendil-works/pi-tui";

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

describe("/schedule in RPC mode", () => {
  interface Dialogs {
    choose: (options: string[]) => string | undefined;
    confirm: () => boolean;
  }

  /** Runs `/schedule` with scripted answers. Returns the notifications it showed. */
  async function runCommand(host: FakeHost, scheduler: JobScheduler, dialogs: Dialogs) {
    registerScheduleCommand(host.pi, () => scheduler);
    const notifications: string[] = [];
    const ctx = {
      mode: "rpc",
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

describe("/schedule in the terminal", () => {
  interface Picker {
    render: (width?: number, rows?: number) => string;
    press: (key: string) => void;
  }

  async function runPicker(
    host: FakeHost,
    scheduler: JobScheduler,
    visit: (picker: Picker) => void,
  ) {
    registerScheduleCommand(host.pi, () => scheduler);
    const confirmations: string[] = [];
    const terminal = { rows: 24 };
    const theme = {
      fg: (_color: string, value: string) => value,
      bold: (value: string) => value,
    } as Theme;
    const ctx = {
      ...host.ctx,
      ui: {
        async custom(factory: Parameters<ExtensionCommandContext["ui"]["custom"]>[0]) {
          let closed = false;
          let choice: unknown;
          const component = await factory(
            { terminal, requestRender() {} } as TUI,
            theme,
            getKeybindings() as KeybindingsManager,
            (result) => {
              closed = true;
              choice = result;
            },
          );
          visit({
            render(width = 80, rows = 24) {
              terminal.rows = rows;
              const lines = component.render(width);
              assert.ok(lines.length <= rows - 5);
              for (const line of lines) assert.ok(visibleWidth(line) <= width);
              return lines.map(stripTerminalSequences).join("\n");
            },
            press(key) {
              assert.ok(!closed, "picker already closed");
              component.handleInput?.(key);
            },
          });
          assert.ok(closed, "picker still open");
          return choice;
        },
        async confirm(title: string, message: string) {
          confirmations.push(`${title} ${message}`);
          return true;
        },
        notify() {},
      },
    };
    await host.commands.get("schedule")?.handler("", ctx as unknown as ExtensionCommandContext);
    return confirmations;
  }

  test("previews only the selected job and keeps long prompts out of the list", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({
      name: "digest",
      prompt: "First line\n" + "Long research summary. ".repeat(200) + "End of digest.",
      dueAt: START + 17 * MINUTE,
      every: 60 * MINUTE,
      skipIfLate: 2 * MINUTE,
    });
    scheduler.add({ name: "later", prompt: "Other prompt.", dueAt: START + 46 * MINUTE });

    const confirmations = await runPicker(host, scheduler, ({ render, press }) => {
      const list = render();
      assert.match(list, /→ digest +16:17 \(in 17m\) +every 1h\n +later +16:46 \(in 46m\)/);
      assert.match(list, /skip if 2m late\n +First line/);
      assert.match(list, /…\n/);
      assert.doesNotMatch(list, /End of digest|Other prompt/);
      press(" ");
      assert.match(render(), /Job details/);
      press("\u001b[F");
      assert.match(render(), /End of digest/);
      press("\u001b");
      press("\u001b[B");
      const next = render();
      assert.match(next, /→ later/);
      assert.match(next, /Other prompt/);
      assert.doesNotMatch(next, /First line|skip if/);
      press("\u001b");
    });
    assert.deepEqual(confirmations, []);
    assert.equal(scheduler.pending().length, 2);
  });

  test("scrolls through the full watch command and prompt, then returns to the watch", async () => {
    const host = createFakeHost();
    const calls = installFakeBash(host);
    const scheduler = createScheduler(host);
    scheduler.add({ name: "first", prompt: "Timer.", dueAt: START + MINUTE });
    await scheduler.watch(
      {
        name: "check-ci",
        trigger: "output",
        match: "ERROR",
        command: "echo start\n" + "  echo 測試 🔎\n".repeat(32) + "echo last",
        prompt: "Report errors.\nKeep it short.",
        timeout: 30 * MINUTE,
      },
      host.toolContext,
    );

    const confirmations = await runPicker(host, scheduler, ({ render, press }) => {
      press("\u001b[B");
      const preview = render();
      assert.match(preview, /→ check-ci +30m left +watch output/);
      assert.match(preview, /Command · matching "ERROR"\n +echo start/);
      assert.doesNotMatch(preview, /echo last|Report errors/);
      press(" ");
      assert.match(render(42, 18), /echo start\n +echo 測試 🔎/);
      press("\r");
      press("\u001b[6~");
      assert.doesNotMatch(render(42, 18), /echo start/);
      press("\u001b[F");
      assert.match(render(36, 16), /echo last\s+Prompt\s+Report errors\.\s+Keep it short/);
      press("\u001b");
      assert.equal(render(), preview);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.signal?.aborted, false);
      press("\r");
    });
    assert.deepEqual(confirmations, [
      "Cancel check-ci? This stops the command and discards pending output.",
    ]);
    assert.equal(calls[0]?.signal?.aborted, true);
    assert.deepEqual(
      scheduler.list().map((job) => job.name),
      ["first"],
    );
  });

  test("selects by job identity even when a narrow pane clips identical prefixes", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    for (let index = 1; index <= 20; index++) {
      scheduler.add({
        name: `very-long-indistinguishable-job-name-${index}`,
        prompt: `Job ${index}.`,
        dueAt: START + MINUTE,
      });
    }
    const confirmations = await runPicker(host, scheduler, ({ render, press }) => {
      assert.match(render(32, 16), /→ very-long-.*… +in 1m/);
      press("\u001b[6~");
      assert.match(render(32, 16), /4\/20/);
      press("\u001b[F");
      assert.match(render(32, 16), /Job 20\./);
      press("\r");
    });
    assert.match(confirmations[0]!, /job-name-20\?/);
    assert.equal(scheduler.pending().length, 19);
    assert.equal(scheduler.find("very-long-indistinguishable-job-name-20"), undefined);
  });
});
