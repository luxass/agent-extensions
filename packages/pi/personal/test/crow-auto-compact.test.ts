import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AssistantMessage, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  estimateTokens,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
  type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  estimateTurnContextTokens,
  ProactiveCompactionController,
} from "../src/relay/crow/auto-compact.ts";
import type { CliproxyCodexStreamSimple } from "../src/relay/crow/codex-stream.ts";
import { createExtensionEvents } from "./fake-host.ts";

const CONTEXT_WINDOW = 100_000;
const model = {
  provider: "crow",
  id: "gpt-test",
  contextWindow: CONTEXT_WINDOW,
} as Model<"openai-codex-responses">;

function assistant(
  totalTokens: number,
  stopReason: AssistantMessage["stopReason"] = "toolUse",
): AssistantMessage {
  return {
    role: "assistant",
    content:
      stopReason === "toolUse"
        ? [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } }]
        : [{ type: "text", text: "Done." }],
    api: "openai-codex-responses",
    provider: "crow",
    model: "gpt-test",
    usage: {
      input: totalTokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 0,
  };
}

function toolResult(text: string): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  };
}

/** A session that stores entries in order, each the child of the one before. */
class FakeSession {
  entries: SessionEntry[] = [];

  append(entry: Record<string, unknown>): string {
    const id = `e${this.entries.length + 1}`;
    const parentId = this.entries.at(-1)?.id ?? null;
    this.entries.push({ ...entry, id, parentId, timestamp: "" } as unknown as SessionEntry);
    return id;
  }

  getLeafEntry(): SessionEntry | undefined {
    return this.entries.at(-1);
  }

  getEntry(id: string): SessionEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }
}

/** Store a tool-use turn the way Pi has when turn_end fires. */
function storeTurn(
  session: FakeSession,
  message: AssistantMessage,
  results: ToolResultMessage[],
): TurnEndEvent {
  const messageEntryId = session.append({ type: "message", message });
  const toolResultEntryIds = results.map((result) =>
    session.append({ type: "message", message: result }),
  );
  return {
    type: "turn_end",
    turnIndex: 0,
    message,
    toolResults: results,
    messageEntryId,
    toolResultEntryIds,
  } as unknown as TurnEndEvent;
}

let agentDir: string;
let cwd: string;
let settingsReads: number;
let settingsWrites: number;
const readFileSyncUncounted = fs.readFileSync;

// Give each write a distinct mtime outside crow's two-second re-read window.
function writeSettings(compaction: Record<string, unknown>): void {
  const path = join(agentDir, "settings.json");
  fs.writeFileSync(path, JSON.stringify({ compaction }), "utf8");
  settingsWrites += 1;
  const mtime = new Date(Date.now() - 600_000 + settingsWrites * 60_000);
  fs.utimesSync(path, mtime, mtime);
}

beforeEach(() => {
  agentDir = fs.mkdtempSync(join(tmpdir(), "crow-auto-compact-agent-"));
  cwd = fs.mkdtempSync(join(tmpdir(), "crow-auto-compact-cwd-"));
  settingsWrites = 0;
  writeSettings({ enabled: true, reserveTokens: 10_000 });
  settingsReads = 0;
  vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]).endsWith("settings.json")) settingsReads += 1;
    return readFileSyncUncounted(...args);
  });
  // Point the `fs` named exports that Pi's SettingsManager imports at the mock.
  syncBuiltinESMExports();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  syncBuiltinESMExports();
  fs.rmSync(agentDir, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

async function startController() {
  const { on, emit } = createExtensionEvents();
  const controller = new ProactiveCompactionController(agentDir, "crow");
  controller.register({ on } as unknown as ExtensionAPI);

  const session = new FakeSession();
  const host = {
    session,
    getContextUsageCalls: 0,
    contextUsageTokens: 0,
    endTurn: (event: TurnEndEvent) => emit(event, ctx),
    endToolTurn: (tokens: number, output = "ok") =>
      emit(storeTurn(session, assistant(tokens), [toolResult(output)]), ctx),
    async nextRequestError(): Promise<string | undefined> {
      const passThrough = (() => "passed through") as unknown as CliproxyCodexStreamSimple;
      const stream = controller.wrapStreamSimple(passThrough)(model, { messages: [] });
      if ((stream as unknown) === "passed through") return undefined;
      return (await stream.result()).errorMessage;
    },
  };
  const ctx = {
    cwd,
    isProjectTrusted: () => false,
    model,
    sessionManager: session,
    getContextUsage() {
      host.getContextUsageCalls += 1;
      return { tokens: host.contextUsageTokens, contextWindow: CONTEXT_WINDOW, percent: 0 };
    },
  } as unknown as ExtensionContext;

  await emit({ type: "session_start", reason: "startup" }, ctx);
  settingsReads = 0;
  return host;
}

describe("proactive compaction on turn_end", () => {
  it("a turn without tool calls reads no settings and does not measure the context", async () => {
    const host = await startController();
    const getLeaf = vi.spyOn(host.session, "getLeafEntry");

    // An unchanged file would hide a settings refresh behind the cache.
    writeSettings({ enabled: true, reserveTokens: 20_000 });
    await host.endTurn(storeTurn(host.session, assistant(95_000, "stop"), []));

    expect(settingsReads).toBe(0);
    expect(getLeaf).not.toHaveBeenCalled();
    expect(host.getContextUsageCalls).toBe(0);
    expect(await host.nextRequestError()).toBeUndefined();
  });

  it("tool-use turns read the settings again only after a settings file changes", async () => {
    const host = await startController();

    for (let turn = 0; turn < 3; turn++) {
      await host.endToolTurn(85_000);
    }
    expect(settingsReads).toBe(0);
    expect(await host.nextRequestError()).toBeUndefined();

    // A larger reserve puts the same context over the threshold.
    writeSettings({ enabled: true, reserveTokens: 20_000 });
    await host.endToolTurn(85_000);
    expect(settingsReads).toBe(1);
    const tokens = 85_000 + estimateTokens(toolResult("ok"));
    expect(await host.nextRequestError()).toContain(`(${tokens} > 80000)`);
  });

  it("reads a settings file changed in the last two seconds on every tool-use turn", async () => {
    const host = await startController();
    const path = join(agentDir, "settings.json");
    fs.writeFileSync(
      path,
      JSON.stringify({ compaction: { enabled: true, reserveTokens: 20_000 } }),
    );
    vi.useFakeTimers({ toFake: ["Date"], now: fs.statSync(path).mtimeMs + 1_000 });

    await host.endToolTurn(1_000);
    expect(settingsReads).toBe(1);
    await host.endToolTurn(1_000);
    expect(settingsReads).toBe(2);
  });

  it("disabled compaction does not measure the context", async () => {
    writeSettings({ enabled: false });
    const host = await startController();
    const getLeaf = vi.spyOn(host.session, "getLeafEntry");

    await host.endToolTurn(99_000);

    expect(getLeaf).not.toHaveBeenCalled();
    expect(host.getContextUsageCalls).toBe(0);
    expect(await host.nextRequestError()).toBeUndefined();
  });

  it("measures the context from the turn instead of the whole session", async () => {
    const host = await startController();
    const output = "x".repeat(40_000);

    await host.endToolTurn(85_000, output);

    expect(host.getContextUsageCalls).toBe(0);
    const tokens = 85_000 + estimateTokens(toolResult(output));
    expect(await host.nextRequestError()).toContain(`(${tokens} > 90000)`);
  });

  it("asks Pi for context usage after a stored edit to a tool result", async () => {
    const host = await startController();
    host.contextUsageTokens = 95_000;
    const event = storeTurn(host.session, assistant(1_000), [toolResult("ok")]);
    host.session.append({
      type: "context_edit",
      targetId: event.toolResultEntryIds[0],
      replacement: null,
    });

    await host.endTurn(event);

    expect(host.getContextUsageCalls).toBe(1);
    expect((await host.nextRequestError()) ?? "").toMatch(/\(95000 > 90000\)$/);
  });
});

describe("estimateTurnContextTokens", () => {
  it("adds Pi's estimate of each tool result to the reported usage", () => {
    const session = new FakeSession();
    session.append({ type: "message", message: { role: "user", content: "hi", timestamp: 0 } });
    const message = assistant(1_000);
    message.content.push({
      type: "toolCall",
      id: "call-2",
      name: "read",
      arguments: { path: "b.ts" },
    });
    // Estimating the two results separately differs from estimating their concatenation.
    const first = toolResult("abc");
    const second = { ...toolResult("abcde"), toolCallId: "call-2" };
    const event = storeTurn(session, message, [first, second]);

    expect(estimateTurnContextTokens(event, session)).toBe(
      1_000 + estimateTokens(first) + estimateTokens(second),
    );
  });

  it("skips entries that add nothing to the context", () => {
    const session = new FakeSession();
    const result = toolResult("abcd");
    const event = storeTurn(session, assistant(1_000), [result]);
    session.append({ type: "custom", customType: "state", data: {} });
    session.append({ type: "label", targetId: event.messageEntryId, label: "x" });

    expect(estimateTurnContextTokens(event, session)).toBe(1_000 + estimateTokens(result));
  });

  it("declines to estimate with changed context, missing usage or an off-branch turn", () => {
    for (const entry of [
      { type: "custom_message", customType: "note", content: "x", display: false },
      { type: "context_edit", replacement: null },
      { type: "compaction", summary: "s" },
      { type: "message", message: { role: "user", content: "steer", timestamp: 0 } },
    ]) {
      const session = new FakeSession();
      const event = storeTurn(session, assistant(1_000), [toolResult("abcd")]);
      session.append(
        entry.type === "context_edit" ? { ...entry, targetId: event.messageEntryId } : entry,
      );
      expect(estimateTurnContextTokens(event, session), entry.type).toBeUndefined();
    }

    const session = new FakeSession();
    const noUsage = storeTurn(session, assistant(0), [toolResult("abcd")]);
    expect(estimateTurnContextTokens(noUsage, session), "no usage").toBeUndefined();

    const elsewhere = new FakeSession();
    const missing = { message: assistant(1_000), messageEntryId: "other-branch" };
    elsewhere.append({ type: "custom", customType: "state" });
    expect(estimateTurnContextTokens(missing, elsewhere), "not on the branch").toBeUndefined();
  });
});
