import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";

import { JobScheduler, type ScheduleDueDetails } from "../src/jobs.ts";
import { registerScheduleTools } from "../src/tools.ts";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const START = new Date(2026, 11, 3, 16, 0).getTime();
export const FAKE_SESSION_ID = "session-1";

export function useScheduleClock() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    now: START,
  });
  return () => {
    vi.useRealTimers();
  };
}

interface FakeEntry {
  type: "custom";
  customType: string;
  data: unknown;
}

type FakeCommand = Parameters<ExtensionAPI["registerCommand"]>[1];

interface SentMessage {
  customType: string;
  content: string;
  details: ScheduleDueDetails;
  triggerTurn: boolean | undefined;
}

interface SchedulerOptions {
  entries?: FakeEntry[];
  runsJobs?: boolean;
}

function createScheduler({ entries = [], runsJobs = true }: SchedulerOptions) {
  const pi = {
    appendEntry(customType: string, data: unknown) {
      entries.push({ type: "custom", customType, data });
    },
    sendMessage(message: Omit<SentMessage, "triggerTurn">, options?: { triggerTurn?: boolean }) {
      host.sent.push({ ...message, triggerTurn: options?.triggerTurn });
    },
    registerTool(tool: ToolDefinition) {
      host.tools.set(tool.name, tool);
    },
    registerCommand(name: string, options: FakeCommand) {
      host.commands.set(name, options);
    },
  };

  const ctx = {
    hasUI: true,
    mode: "tui",
    isIdle: (): boolean => host.idle,
    sessionManager: {
      getEntries: () => entries,
      getSessionId: () => FAKE_SESSION_ID,
    },
    ui: {
      async confirm() {
        return true;
      },
      setStatus(key: string, text: string | undefined) {
        host.statuses.set(key, text);
      },
    },
  };

  const host = {
    pi: pi as unknown as ExtensionAPI,
    ctx: ctx as unknown as ExtensionToolContext,
    entries,
    sent: [] as SentMessage[],
    tools: new Map<string, ToolDefinition>(),
    commands: new Map<string, FakeCommand>(),
    statuses: new Map<string, string | undefined>(),
    idle: true,
  };
  const scheduler = new JobScheduler(host.pi, host.ctx, FAKE_SESSION_ID, runsJobs);
  return { host, scheduler };
}

export type FakeHost = ReturnType<typeof createScheduler>["host"];

export function startScheduler(options: SchedulerOptions = {}) {
  const { host, scheduler } = createScheduler(options);
  scheduler.restore();
  scheduler.start();
  vi.advanceTimersByTime(0);
  return { host, scheduler };
}

export function registerTools(options: { runsJobs?: boolean; withSession?: boolean } = {}) {
  const { host, scheduler } = createScheduler(options);
  registerScheduleTools(host.pi, () => (options.withSession === false ? undefined : scheduler));

  function execute(name: string, params: Record<string, unknown>, signal?: AbortSignal) {
    const tool = host.tools.get(name);
    if (!tool) throw new Error(`No tool named ${name}`);
    return tool.execute("call-1", params, signal, undefined, host.ctx);
  }

  async function run(name: string, params: Record<string, unknown>) {
    const result = await execute(name, params);
    return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  }

  return { host, scheduler, execute, run };
}

interface FakeBashCall {
  name: string;
  args: unknown;
  signal?: AbortSignal;
  /** Bash reports cumulative output, not deltas. */
  update: (text: string, truncated?: boolean) => void;
  finish: (text: string, exitCode?: number) => void;
  /** A tool_result hook that replaces content also removes the original structured output. */
  finishFiltered: (text: string, isError?: boolean) => void;
  block: (reason: string, terminate?: boolean) => void;
}

/** Installs a callable Bash tool. The test drives its output and completion independently. */
export function installFakeBash(host: FakeHost, waitForApproval = false): FakeBashCall[] {
  const calls: FakeBashCall[] = [];
  const executeTool: ExtensionToolContext["executeTool"] = (name, args, options) => {
    return new Promise((resolve) => {
      const toolCall = { type: "toolCall" as const, id: "watch/1", name, arguments: {} };
      calls.push({
        name,
        args,
        signal: options?.signal,
        update(text, truncated) {
          options?.onUpdate?.({
            content: [{ type: "text", text }],
            details: truncated ? { truncation: { truncated: true } } : undefined,
          });
        },
        finish(text, exitCode = 0) {
          resolve({
            toolCall,
            isError: exitCode !== 0,
            durationMs: 0,
            result: {
              content: [{ type: "text", text }],
              details: undefined,
              structuredContent: { exit_code: exitCode, output: text },
            },
          });
        },
        finishFiltered(text, isError = false) {
          resolve({
            toolCall,
            isError,
            durationMs: 1,
            result: { content: [{ type: "text", text }], details: undefined },
          });
        },
        block(reason, terminate) {
          resolve({
            toolCall,
            isError: true,
            result: { content: [{ type: "text", text: reason }], details: undefined, terminate },
          });
        },
      });
      // Built-in Bash announces that it passed preflight, even before it receives any output.
      if (!waitForApproval) options?.onUpdate?.({ content: [], details: undefined });
    });
  };
  Object.assign(host.ctx, { tools: [{ name: "bash" }], executeTool });
  return calls;
}
