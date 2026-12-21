import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { setImmediate } from "node:timers/promises";

import type {
  ExtensionAPI,
  SessionBeforeCompactResult,
  SessionEntry,
  TurnEndEventResult,
} from "@earendil-works/pi-coding-agent";

import backgroundCompaction from "../src/index.ts";

const previousDir = process.env.PI_CODING_AGENT_DIR;
export const agentDir = mkdtempSync(join(tmpdir(), "pi-compaction-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => {
  if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousDir;
  rmSync(agentDir, { recursive: true, force: true });
});

export const timestamp = new Date(0).toISOString();

export function user(id: string, parentId: string | null): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: { role: "user", content: id.repeat(100), timestamp: 0 },
  };
}

export function assistant(id: string, parentId: string, input: number): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp,
    message: {
      role: "assistant",
      model: "test",
      provider: "test",
      api: "openai-responses",
      timestamp: 0,
      stopReason: "stop",
      content: [{ type: "text", text: "OK" }],
      usage: {
        input,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 1,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  };
}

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
  const branch = [user("a", null), user("b", "a")];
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
  let status!: () => Promise<void>;
  backgroundCompaction({
    on: handlers.set.bind(handlers),
    registerCommand(
      name: string,
      options: { handler: (args: string, context: typeof ctx) => Promise<void> },
    ) {
      assert.equal(name, "background-compaction");
      status = () => options.handler("", ctx);
    },
    getSettings: () => ({ retry, compaction: settings, backgroundCompaction: { idle } }),
    getThinkingLevel: () => "off",
  } as unknown as ExtensionAPI);

  function emit(name: string, event: unknown = {}) {
    const handler = handlers.get(name);
    assert.ok(handler, `Missing ${name} handler`);
    return handler(event, ctx);
  }
  function nonBlockingTurn() {
    assert.equal(turn(), undefined, "Preparation must not block a turn");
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
    assert.ok(request, `Missing summary request ${index}`);
    request.resolve(text);
    await setImmediate();
  }
  return {
    turn,
    nonBlockingTurn,
    compact,
    emit,
    reply,
    branch,
    requests,
    notices,
    statuses,
    status,
    usage,
    calls,
  };
}
