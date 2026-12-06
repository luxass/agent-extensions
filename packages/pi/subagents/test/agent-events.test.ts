import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { AgentSessionEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { applySubagentEvent, type SubagentManager } from "../src/manager.ts";
import { registerAgentTool } from "../src/tools.ts";
import { assistantMessage, messageUpdate, sampleRecord } from "./fixtures.ts";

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
  test("a streamed reply reports one change, not one per chunk", () => {
    const record = runningRecord();
    let changes = 0;
    if (applySubagentEvent(record, { type: "turn_start" })) changes++;
    let text = "";
    for (let chunk = 0; chunk < 500; chunk++) {
      text += "word";
      if (applySubagentEvent(record, messageUpdate(text))) changes++;
    }
    // "starting" to "thinking", then "thinking" to "writing".
    assert.equal(changes, 2);
    assert.equal(record.activity, "writing");
  });

  test("a turn that starts while the agent already thinks changes nothing", () => {
    const record = runningRecord();
    record.activity = "thinking";
    assert.equal(applySubagentEvent(record, { type: "turn_start" }), false);
  });

  test("tool calls and finished replies always change what the card shows", () => {
    const record = runningRecord();
    const toolStart = {
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "read",
      args: { path: "src/auth.ts" },
    } as AgentSessionEvent;
    assert.equal(applySubagentEvent(record, toolStart), true);
    assert.equal(applySubagentEvent(record, toolStart), true);
    assert.equal(record.toolUses, 2);
    assert.equal(record.activity, "read src/auth.ts");

    const end = { type: "message_end", message: assistantMessage("Done.") } as AgentSessionEvent;
    assert.equal(applySubagentEvent(record, end), true);
    assert.equal(record.turns, 1);
    assert.deepEqual(record.tokens, {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      total: 120,
    });
  });

  test("events the card does not show report no change", () => {
    const record = runningRecord();
    const before = structuredClone(record);
    const userUpdate = {
      ...messageUpdate("hi"),
      message: { role: "user", content: "hi", timestamp: 0 },
    } as AgentSessionEvent;
    assert.equal(applySubagentEvent(record, userUpdate), false);
    assert.equal(applySubagentEvent(record, { type: "agent_start" }), false);
    assert.deepEqual(record, before);
  });
});

describe("foreground Agent call progress", () => {
  test("sends an update only when its text changes", async () => {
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
    // Other agents notify too, and so does every streamed chunk before this fix.
    for (let index = 0; index < 50; index++) notifyAll();
    record.activity = "read src/auth.ts";
    notifyAll();
    notifyAll();

    assert.deepEqual(updates, ["auth-review: thinking", "auth-review: read src/auth.ts"]);
    finish?.("finished");
    await call;
    assert.equal(listeners.size, 0);
  });
});
