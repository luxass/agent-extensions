import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

import type { SubagentRecord } from "../src/manager.ts";

/** A finished agent record. Pass fields to change any of them. */
export function sampleRecord(fields: Partial<SubagentRecord> = {}): SubagentRecord {
  return {
    sessionId: "main-session",
    id: "agent-1",
    name: "auth-review",
    agentType: "explorer",
    task: "Review the auth module",
    status: "completed",
    run: 1,
    requestId: 0,
    background: false,
    receipt: "consumed",
    model: "openai/gpt-6.1-sol",
    thinking: "medium",
    maxTurns: 0,
    tools: ["read", "grep"],
    queuedAt: Date.UTC(2026, 11, 1, 9, 0, 0),
    startedAt: Date.UTC(2026, 11, 1, 9, 0, 1),
    endedAt: Date.UTC(2026, 11, 1, 9, 2, 5),
    activity: "completed",
    turns: 4,
    toolUses: 7,
    tokens: { input: 12_000, output: 3_400, cacheRead: 40_000, cacheWrite: 900, total: 16_300 },
    contextPercent: 12,
    partial: false,
    result: "",
    ...fields,
  };
}

/** An assistant reply as the events carry it. */
export function assistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-6.1-sol",
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

type TranscriptMessage = AgentSession["messages"][number];

/**
 * A transcript of `turns` turns. Each turn is an assistant reply with one `probe` tool call and
 * the call's result. It starts with the user's prompt.
 */
export function sampleTranscript(turns: number, start = 0): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [
    { role: "user", content: "Review the auth module", timestamp: start },
  ];
  for (let turn = 1; turn <= turns; turn++) {
    const reply = assistantMessage(`Turn ${turn}: reading **file ${turn}**.`);
    reply.content.push({
      type: "toolCall",
      id: `call-${turn}`,
      name: "probe",
      arguments: { path: `f${turn}.ts` },
    });
    reply.stopReason = "toolUse";
    reply.timestamp = start + turn * 10;
    messages.push(reply, {
      role: "toolResult",
      toolCallId: `call-${turn}`,
      toolName: "probe",
      content: [{ type: "text", text: `contents of f${turn}.ts` }],
      isError: false,
      timestamp: start + turn * 10 + 5,
    });
  }
  return messages;
}
