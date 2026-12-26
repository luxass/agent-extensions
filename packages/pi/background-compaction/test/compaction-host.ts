import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import type {
  ExtensionAPI,
  SessionBeforeCompactResult,
  SessionEntry,
  TurnEndEventResult,
} from "@earendil-works/pi-coding-agent";
import { afterAll, vi } from "vitest";

import backgroundCompaction from "../src/index.ts";
import { user } from "./session-entries.ts";

// A failed summary can write a log, even when the test does not inspect it.
export const agentDir = mkdtempSync(join(tmpdir(), "pi-compaction-"));
vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(agentDir, { recursive: true, force: true });
});

interface HostOptions {
  enabled?: boolean;
  retry?: ReturnType<ExtensionAPI["getSettings"]>["retry"];
  keepRecentTokens?: number;
  idle?: unknown;
  contextWindow?: number;
  cacheSeconds?: number;
  reserves?: {
    reserveTokens?: number;
    modelOverrides?: Record<string, { reserveTokens: number }>;
  };
}

interface SummaryRequest {
  signal: AbortSignal;
  prompt: string;
  maxRetries?: number;
  timeoutMs?: number;
  fail: (message: string) => void;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

export function compactionHost({
  enabled = true,
  retry,
  keepRecentTokens = 5,
  idle,
  contextWindow = 11000,
  cacheSeconds,
  reserves = { reserveTokens: 1000 },
}: HostOptions = {}) {
  const settings = { ...reserves, enabled, keepRecentTokens };
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const branch: SessionEntry[] = [user("a", null), user("b", "a")];
  const requests: SummaryRequest[] = [];
  const notices: string[] = [];
  const statuses: (string | undefined)[] = [];
  const calls: { customInstructions: string; onComplete: () => void }[] = [];
  const usage = { tokens: 8000, contextWindow };
  const ctx = {
    isIdle: () => true,
    hasPendingMessages: () => false,
    compact: (options: (typeof calls)[number]) => calls.push(options),
    mode: "tui",
    ui: {
      setStatus: (_key: string, value: string | undefined) => statuses.push(value),
      notify: (message: string) => notices.push(message),
    },
    model: {
      provider: "test",
      id: "test",
      contextWindow,
      promptCache: { short: cacheSeconds, long: cacheSeconds },
    },
    getContextUsage: () => usage,
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
      getHeader: () => ({}),
      getSessionId: () => "test",
      getSessionDir: () => "/sessions/test",
    },
    modelRegistry: {
      streamSimple(
        _model: unknown,
        context: unknown,
        {
          signal,
          maxRetries,
          timeoutMs,
        }: { signal: AbortSignal; maxRetries?: number; timeoutMs?: number },
      ) {
        const reply = new Promise<unknown>((resolve, reject) => {
          requests.push({
            signal,
            maxRetries,
            timeoutMs,
            prompt: JSON.stringify(context),
            resolve: (text) => resolve({ stopReason: "stop", content: [{ type: "text", text }] }),
            fail: (errorMessage) => resolve({ stopReason: "error", errorMessage, content: [] }),
            reject,
          });
        });
        return { result: () => reply };
      },
    },
  };
  let command!: { name: string; run: () => Promise<void> };
  backgroundCompaction({
    on: handlers.set.bind(handlers),
    registerCommand(
      name: string,
      options: { handler: (args: string, context: typeof ctx) => Promise<void> },
    ) {
      command = { name, run: () => options.handler("", ctx) };
    },
    getSettings: () => ({ retry, compaction: settings, backgroundCompaction: { idle } }),
    getThinkingLevel: () => "off",
  } as unknown as ExtensionAPI);

  function emit(name: string, event: unknown = {}) {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`Missing ${name} handler`);
    return handler(event, ctx);
  }
  function turn() {
    return emit("turn_end", {
      entries: [],
      message: { role: "assistant", stopReason: "stop" },
    }) as Promise<TurnEndEventResult | undefined> | undefined;
  }
  function compact(reason = "threshold", tokensBefore = 10100, customInstructions?: string) {
    return emit("session_before_compact", {
      preparation: { settings, tokensBefore },
      branchEntries: branch,
      reason,
      customInstructions,
      signal: new AbortController().signal,
    }) as Promise<SessionBeforeCompactResult | undefined> | undefined;
  }
  async function reply(text: string, index = requests.length - 1) {
    const request = requests[index];
    if (!request) throw new Error(`Missing summary request ${index}`);
    request.resolve(text);
    await setImmediate();
  }
  return {
    turn,
    compact,
    emit,
    reply,
    branch,
    requests,
    notices,
    statuses,
    command,
    usage,
    calls,
  };
}
