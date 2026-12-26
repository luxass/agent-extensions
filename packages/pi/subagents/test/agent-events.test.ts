import type { AgentSessionEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { applySubagentEvent, type SubagentManager } from "../src/manager.ts";
import { registerAgentTool } from "../src/tools.ts";
import { assistantMessage, sampleRecord } from "./fixtures.ts";

/** One streamed chunk of an assistant reply. */
function messageUpdate(text: string): AgentSessionEvent {
  return {
    type: "message_update",
    message: assistantMessage(text),
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text.slice(-4) },
  } as AgentSessionEvent;
}

function runningRecord() {
  return sampleRecord({
    status: "running",
    activity: "starting",
    turns: 0,
    toolUses: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    endedAt: undefined,
  });
}

describe("applySubagentEvent", () => {
  it("reports only the transitions into thinking and writing", () => {
    const record = runningRecord();
    expect(applySubagentEvent(record, { type: "turn_start" })).toBe(true);
    expect(record.activity).toBe("thinking");
    expect(applySubagentEvent(record, { type: "turn_start" })).toBe(false);
    expect(applySubagentEvent(record, messageUpdate("Read"))).toBe(true);
    expect(record.activity).toBe("writing");
    expect(applySubagentEvent(record, messageUpdate("Read it."))).toBe(false);
  });

  it("tool calls and finished replies always change what the card shows", () => {
    const record = runningRecord();
    const toolStart = {
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "read",
      args: { path: "src/auth.ts" },
    } as const;
    expect(applySubagentEvent(record, toolStart)).toBe(true);
    expect(applySubagentEvent(record, { ...toolStart, toolCallId: "call-2" })).toBe(true);
    expect(record.toolUses).toBe(2);
    expect(record.activity).toBe("read src/auth.ts");

    const end = { type: "message_end", message: assistantMessage("Done.") } as AgentSessionEvent;
    expect(applySubagentEvent(record, end)).toBe(true);
    expect(record.turns).toBe(1);
    expect(record.tokens).toStrictEqual({
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      total: 120,
    });
  });

  it("events the card does not show report no change", () => {
    const record = runningRecord();
    const before = structuredClone(record);
    const userMessage = { role: "user", content: "hi", timestamp: 0 } as const;
    expect(applySubagentEvent(record, { type: "message_end", message: userMessage })).toBe(false);
    expect(applySubagentEvent(record, { type: "agent_start" })).toBe(false);
    expect(record).toStrictEqual(before);
  });
});

describe("foreground Agent call progress", () => {
  it("sends an update only when its text changes", async () => {
    const record = runningRecord();
    const listeners = new Set<() => void>();
    let finish: ((outcome: "finished") => void) | undefined;
    const manager = {
      find: () => undefined,
      continuesWithoutConversation: () => false,
      launch: () => record,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      waitForeground: () => new Promise<"finished">((resolve) => (finish = resolve)),
    } as unknown as SubagentManager;
    let execute: ((...args: unknown[]) => Promise<unknown>) | undefined;
    const pi = {
      registerTool(tool: { execute: typeof execute }) {
        execute = tool.execute;
      },
    } as unknown as ExtensionAPI;
    registerAgentTool(pi, () => manager, undefined);

    const updates: string[] = [];
    const onUpdate = (result: { content: { text: string }[] }) => {
      updates.push(result.content[0]?.text ?? "");
    };
    const call = execute?.("call-1", { prompt: "Review auth" }, undefined, onUpdate);
    const notifyAll = () => {
      for (const listener of listeners) listener();
    };

    record.activity = "thinking";
    notifyAll();
    // Another agent can notify without changing this one.
    notifyAll();
    record.activity = "read src/auth.ts";
    notifyAll();
    notifyAll();

    expect(updates).toStrictEqual(["auth-review: thinking", "auth-review: read src/auth.ts"]);
    finish?.("finished");
    await call;
    expect(listeners.size).toBe(0);
  });
});
