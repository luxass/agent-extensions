import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import type { AssistantMessage, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";

import {
  estimateTurnContextTokens,
  ProactiveCompactionController,
} from "../src/relay/crow/auto-compact.ts";
import type { CliproxyCodexStreamSimple } from "../src/relay/crow/codex-stream.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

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
const readFileSyncUncounted = fs.readFileSync;

let settingsWrites = 0;

/**
 * Write the global settings file. Its mtime is set a minute or more in the past, since crow
 * reads a file changed in the last two seconds again on every turn.
 */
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
  writeSettings({ enabled: true, reserveTokens: 10_000 });
  settingsReads = 0;
  mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]).endsWith("settings.json")) settingsReads += 1;
    return readFileSyncUncounted(...args);
  });
  // Point the `fs` named exports that Pi's SettingsManager imports at the mock.
  syncBuiltinESMExports();
});

afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  fs.rmSync(agentDir, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

/** The controller in a fake host, with counters for the work a turn_end does. */
async function startController() {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  };
  const controller = new ProactiveCompactionController(agentDir, "crow");
  controller.register(pi as unknown as ExtensionAPI);

  const session = new FakeSession();
  const host = {
    session,
    /** Calls of `ctx.getContextUsage()`, which projects the whole session in Pi. */
    getContextUsageCalls: 0,
    /** What `ctx.getContextUsage()` reports. */
    contextUsageTokens: 0,
    async emit(event: string, payload: unknown) {
      for (const handler of handlers.get(event) ?? []) {
        await handler(payload, ctx);
      }
    },
    /** The error a request would end with, or undefined when crow passes it on. */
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

  await host.emit("session_start", { type: "session_start", reason: "startup" });
  settingsReads = 0;
  return host;
}

describe("proactive compaction on turn_end", () => {
  test("a turn without tool calls reads no settings and does not measure the context", async () => {
    const host = await startController();

    for (let turn = 0; turn < 3; turn++) {
      await host.emit("turn_end", storeTurn(host.session, assistant(95_000, "stop"), []));
    }

    assert.equal(settingsReads, 0);
    assert.equal(host.getContextUsageCalls, 0);
    assert.equal(await host.nextRequestError(), undefined);
  });

  test("tool-use turns read the settings again only after a settings file changes", async () => {
    const host = await startController();

    for (let turn = 0; turn < 3; turn++) {
      await host.emit("turn_end", storeTurn(host.session, assistant(85_000), [toolResult("ok")]));
    }
    assert.equal(settingsReads, 0);
    assert.equal(await host.nextRequestError(), undefined);

    // A larger reserve puts the same context over the threshold.
    writeSettings({ enabled: true, reserveTokens: 20_000 });
    await host.emit("turn_end", storeTurn(host.session, assistant(85_000), [toolResult("ok")]));
    assert.equal(settingsReads, 1);
    assert.match((await host.nextRequestError()) ?? "", /\(85001 > 80000\)$/);
  });

  test("reads a settings file changed in the last two seconds on every tool-use turn", async () => {
    const host = await startController();
    fs.writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ compaction: { enabled: true, reserveTokens: 20_000 } }),
    );

    await host.emit("turn_end", storeTurn(host.session, assistant(85_000), [toolResult("ok")]));
    await host.emit("turn_end", storeTurn(host.session, assistant(1_000), [toolResult("ok")]));

    assert.equal(settingsReads, 2);
  });

  test("disabled compaction does not measure the context", async () => {
    writeSettings({ enabled: false });
    const host = await startController();

    await host.emit("turn_end", storeTurn(host.session, assistant(99_000), [toolResult("ok")]));

    assert.equal(host.getContextUsageCalls, 0);
    assert.equal(await host.nextRequestError(), undefined);
  });

  test("measures the context from the turn instead of the whole session", async () => {
    const host = await startController();
    const output = "x".repeat(40_000);

    await host.emit("turn_end", storeTurn(host.session, assistant(85_000), [toolResult(output)]));

    assert.equal(host.getContextUsageCalls, 0);
    // 85,000 reported tokens plus 40,000 characters at four characters a token.
    assert.match((await host.nextRequestError()) ?? "", /\(95000 > 90000\)$/);
  });

  test("asks Pi when the session holds more than the turn", async () => {
    const host = await startController();
    host.contextUsageTokens = 95_000;
    const event = storeTurn(host.session, assistant(1_000), [toolResult("ok")]);
    host.session.append({ type: "context_edit", targetId: event.toolResultEntryIds[0] });

    await host.emit("turn_end", event);

    assert.equal(host.getContextUsageCalls, 1);
    assert.match((await host.nextRequestError()) ?? "", /\(95000 > 90000\)$/);
  });
});

describe("estimateTurnContextTokens", () => {
  test("adds Pi's estimate of each tool result to the reported usage", () => {
    const session = new FakeSession();
    session.append({ type: "message", message: { role: "user", content: "hi", timestamp: 0 } });
    const event = storeTurn(session, assistant(1_000), [toolResult("abcd"), toolResult("abcde")]);

    assert.equal(estimateTurnContextTokens(event, session), 1_000 + 1 + 2);
  });

  test("skips entries that add nothing to the context", () => {
    const session = new FakeSession();
    const event = storeTurn(session, assistant(1_000), [toolResult("abcd")]);
    session.append({ type: "custom", customType: "state", data: {} });
    session.append({ type: "label", targetId: event.messageEntryId, label: "x" });

    assert.equal(estimateTurnContextTokens(event, session), 1_001);
  });

  test("leaves the answer to Pi when it would compute it differently", () => {
    const cases: [string, (session: FakeSession, event: TurnEndEvent) => void][] = [
      ["custom message", (session) => session.append({ type: "custom_message", content: "x" })],
      [
        "context edit",
        (session, event) =>
          session.append({ type: "context_edit", targetId: event.messageEntryId }),
      ],
      ["compaction", (session) => session.append({ type: "compaction", summary: "s" })],
      [
        "user message",
        (session) =>
          session.append({
            type: "message",
            message: { role: "user", content: "steer", timestamp: 0 },
          }),
      ],
    ];
    for (const [name, append] of cases) {
      const session = new FakeSession();
      const event = storeTurn(session, assistant(1_000), [toolResult("abcd")]);
      append(session, event);
      assert.equal(estimateTurnContextTokens(event, session), undefined, name);
    }

    const session = new FakeSession();
    const noUsage = storeTurn(session, assistant(0), [toolResult("abcd")]);
    assert.equal(estimateTurnContextTokens(noUsage, session), undefined, "no usage");

    const elsewhere = new FakeSession();
    const missing = { ...storeTurn(new FakeSession(), assistant(1_000), []), messageEntryId: "x" };
    elsewhere.append({ type: "message", message: toolResult("abcd") });
    assert.equal(estimateTurnContextTokens(missing, elsewhere), undefined, "not on the branch");
  });
});
