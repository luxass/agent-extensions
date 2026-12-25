import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import type { ScheduleDueDetails, ScheduledJob } from "../src/jobs.ts";

/** The session id that fake sessions use. */
export const FAKE_SESSION_ID = "session-1";

/** A custom entry as `pi.appendEntry` saves it. */
export interface FakeEntry {
  type: "custom";
  customType: string;
  data: unknown;
}

/** Options of a command registered with `pi.registerCommand`. */
export type FakeCommand = Parameters<ExtensionAPI["registerCommand"]>[1];

/** A message sent with `pi.sendMessage`, with the options it was sent with. */
export interface SentMessage {
  customType: string;
  content: string;
  details: ScheduleDueDetails;
  triggerTurn: boolean | undefined;
}

/**
 * The parts of Pi's extension API and context that the scheduler, tools, and status line use.
 * Everything they send or save is recorded for the test to read.
 */
export interface FakeHost {
  pi: ExtensionAPI;
  ctx: ExtensionContext;
  toolContext: ExtensionToolContext;
  entries: FakeEntry[];
  sent: SentMessage[];
  tools: Map<string, ToolDefinition>;
  commands: Map<string, FakeCommand>;
  /** Footer status texts by key. A cleared status is `undefined`. */
  statuses: Map<string, string | undefined>;
  /** What `ctx.isIdle()` returns. Tests set it to false to act as compaction. */
  idle: boolean;
}

/** A fake host. `entries` act as the session file that `restore()` reads. */
export function createFakeHost(entries: FakeEntry[] = []): FakeHost {
  const host: FakeHost = {
    pi: undefined as unknown as ExtensionAPI,
    ctx: undefined as unknown as ExtensionContext,
    toolContext: undefined as unknown as ExtensionToolContext,
    entries,
    sent: [],
    tools: new Map(),
    commands: new Map(),
    statuses: new Map(),
    idle: true,
  };

  const pi = {
    appendEntry(customType: string, data: unknown) {
      host.entries.push({ type: "custom", customType, data });
    },
    sendMessage(
      message: { customType: string; content: string; details: ScheduleDueDetails },
      options?: { triggerTurn?: boolean },
    ) {
      host.sent.push({
        customType: message.customType,
        content: message.content,
        details: message.details,
        triggerTurn: options?.triggerTurn,
      });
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
    isIdle: () => host.idle,
    sessionManager: {
      getEntries: () => host.entries,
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

  host.pi = pi as unknown as ExtensionAPI;
  host.ctx = ctx as unknown as ExtensionContext;
  host.toolContext = ctx as unknown as ExtensionToolContext;
  return host;
}

export interface FakeBashCall {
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
  Object.assign(host.toolContext, { tools: [{ name: "bash" }], executeTool });
  return calls;
}

/** The snapshots of scheduled jobs that the host saved, oldest first. */
export function savedJobs(host: FakeHost): ScheduledJob[] {
  return host.entries.flatMap((entry) =>
    entry.customType === "schedule-job" ? [entry.data as ScheduledJob] : [],
  );
}

/** A saved job snapshot, for restoring a session that already has jobs. */
export function jobEntry(job: Partial<ScheduledJob> & Pick<ScheduledJob, "id">): FakeEntry {
  const data: ScheduledJob = {
    sessionId: FAKE_SESSION_ID,
    name: job.id,
    prompt: `Prompt of ${job.id}`,
    createdAt: 0,
    dueAt: 0,
    status: "pending",
    runs: 0,
    ...job,
  };
  return { type: "custom", customType: "schedule-job", data };
}
