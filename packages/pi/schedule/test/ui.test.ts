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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  vi.advanceTimersByTime(0);
  return scheduler;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    now: START,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("installScheduleStatus", () => {
  it("shows the next job, counts down, and hides when no job is pending", () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    installScheduleStatus(host.ctx, scheduler);
    expect(host.statuses.get(SCHEDULE_STATUS)).toBeUndefined();

    scheduler.add({ name: "later", prompt: "Later.", dueAt: START + 20 * MINUTE });
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + 2 * MINUTE });
    expect(host.statuses.get(SCHEDULE_STATUS)).toBe("⏰ check-ci in 2m +1");

    vi.advanceTimersByTime(MINUTE + 30 * SECOND);
    expect(host.statuses.get(SCHEDULE_STATUS)).toBe("⏰ check-ci in 30s +1");

    scheduler.cancel("later");
    vi.advanceTimersByTime(30 * SECOND);
    expect(host.statuses.get(SCHEDULE_STATUS)).toBeUndefined();
  });

  it("clears the status when removed", () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    const remove = installScheduleStatus(host.ctx, scheduler);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    remove();
    expect(host.statuses.get(SCHEDULE_STATUS)).toBeUndefined();
    scheduler.add({ name: "other", prompt: "Other.", dueAt: START + MINUTE });
    expect(host.statuses.get(SCHEDULE_STATUS)).toBeUndefined();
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

  it("says so when no job is scheduled", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    const notifications = await runCommand(host, scheduler, {
      choose: () => expect.fail("no list expected"),
      confirm: () => expect.fail("no confirmation expected"),
    });
    expect(notifications).toStrictEqual(["No jobs are scheduled."]);
  });

  it("cancels the chosen job after confirmation", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });
    scheduler.add({ name: "ping", prompt: "Ping.", dueAt: START + 2 * MINUTE, every: MINUTE });

    const notifications = await runCommand(host, scheduler, {
      choose: (options) => options.find((option) => option.startsWith("ping ·")),
      confirm: () => true,
    });

    expect(notifications).toStrictEqual(["Cancelled ping."]);
    expect(scheduler.pending().map((job) => job.name)).toStrictEqual(["check-ci"]);
  });

  it("shows watches alongside timers in the footer and cancels one from /schedule", async () => {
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
    expect(host.statuses.get(SCHEDULE_STATUS)).toBe("👀 ci");
    scheduler.add({ name: "later", prompt: "Later.", dueAt: START + 10 * MINUTE });
    expect(host.statuses.get(SCHEDULE_STATUS)).toBe("⏰ later in 10m · 👀 ci");

    const messages = await runCommand(host, scheduler, {
      choose: (options) => options.find((option) => option.startsWith("ci · watch exit")),
      confirm: () => true,
    });
    expect(messages).toStrictEqual(["Cancelled ci."]);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(host.statuses.get(SCHEDULE_STATUS)).toBe("⏰ later in 10m");
    remove();
  });

  it("keeps the job when the confirmation is declined", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    await runCommand(host, scheduler, { choose: (options) => options[0], confirm: () => false });
    expect(scheduler.pending()).toHaveLength(1);
  });

  it("does not cancel a new job that took the name while the dialog was open", async () => {
    const host = createFakeHost();
    const scheduler = createScheduler(host);
    scheduler.add({ name: "check-ci", prompt: "Check CI.", dueAt: START + MINUTE });

    await runCommand(host, scheduler, {
      choose: (options) => options[0],
      confirm: () => {
        // The chosen job runs, and the model schedules a new one with the same name.
        vi.advanceTimersByTime(MINUTE);
        scheduler.add({ name: "check-ci", prompt: "Check CI again.", dueAt: Date.now() + MINUTE });
        return true;
      },
    });

    expect(scheduler.pending().map((job) => job.prompt)).toStrictEqual(["Check CI again."]);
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
              expect(lines.length).toBeLessThanOrEqual(rows - 5);
              for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
              return lines.map(stripTerminalSequences).join("\n");
            },
            press(key) {
              expect(closed, "picker already closed").toBe(false);
              component.handleInput?.(key);
            },
          });
          expect(closed, "picker still open").toBe(true);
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

  it("previews only the selected job and keeps long prompts out of the list", async () => {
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
      expect(list).toMatch(/→ digest +16:17 \(in 17m\) +every 1h\n +later +16:46 \(in 46m\)/);
      expect(list).toMatch(/skip if 2m late\n +First line/);
      expect(list).toMatch(/…\n/);
      expect(list).not.toMatch(/End of digest|Other prompt/);
      press(" ");
      expect(render()).toMatch(/Job details/);
      press("\u001b[F");
      expect(render()).toMatch(/End of digest/);
      press("\u001b");
      press("\u001b[B");
      const next = render();
      expect(next).toMatch(/→ later/);
      expect(next).toMatch(/Other prompt/);
      expect(next).not.toMatch(/First line|skip if/);
      press("\u001b");
    });
    expect(confirmations).toStrictEqual([]);
    expect(scheduler.pending()).toHaveLength(2);
  });

  it("scrolls through the full watch command and prompt, then returns to the watch", async () => {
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
      expect(preview).toMatch(/→ check-ci +30m left +watch output/);
      expect(preview).toMatch(/Command · matching "ERROR"\n +echo start/);
      expect(preview).not.toMatch(/echo last|Report errors/);
      press(" ");
      expect(render(42, 18)).toMatch(/echo start\n +echo 測試 🔎/);
      press("\r");
      press("\u001b[6~");
      expect(render(42, 18)).not.toMatch(/echo start/);
      press("\u001b[F");
      expect(render(36, 16)).toMatch(/echo last\s+Prompt\s+Report errors\.\s+Keep it short/);
      press("\u001b");
      expect(render()).toBe(preview);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.signal?.aborted).toBe(false);
      press("\r");
    });
    expect(confirmations).toStrictEqual([
      "Cancel check-ci? This stops the command and discards pending output.",
    ]);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(scheduler.list().map((job) => job.name)).toStrictEqual(["first"]);
  });

  it("selects by job identity even when a narrow pane clips identical prefixes", async () => {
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
      expect(render(32, 16)).toMatch(/→ very-long-.*… +in 1m/);
      press("\u001b[6~");
      expect(render(32, 16)).toMatch(/4\/20/);
      press("\u001b[F");
      expect(render(32, 16)).toMatch(/Job 20\./);
      press("\r");
    });
    expect(confirmations[0]!).toMatch(/job-name-20\?/);
    expect(scheduler.pending()).toHaveLength(19);
    expect(scheduler.find("very-long-indistinguishable-job-name-20")).toBeUndefined();
  });
});
