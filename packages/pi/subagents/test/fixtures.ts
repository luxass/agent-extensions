import type { AgentSessionEvent, Theme } from "@earendil-works/pi-coding-agent";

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

/** A long Markdown answer with a code fence before its first line of words. */
export function sampleAnswer(paragraphs = 40): string {
  const body = Array.from(
    { length: paragraphs },
    (_, index) =>
      `Finding ${index + 1}: the **session token** in \`auth/${index}.ts\` is checked twice.`,
  );
  return ["```", "ignored fence", "```", ...body].join("\n");
}

type AssistantEvent = Extract<AgentSessionEvent, { type: "message_end" }>;

/** An assistant reply as the events carry it. */
export function assistantMessage(text: string): AssistantEvent["message"] {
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

/** One streamed chunk of an assistant reply. */
export function messageUpdate(text: string): AgentSessionEvent {
  return {
    type: "message_update",
    message: assistantMessage(text),
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text.slice(-4) },
  } as AgentSessionEvent;
}

/** Distinct SGR codes per color, so styling shows in output and widths stay correct. */
function sgr(open: string, close: string, text: string): string {
  return `\u001b[${open}m${text}\u001b[${close}m`;
}

/** A 256-color code derived from the color's name, so it does not depend on the order of calls. */
function colorCode(color: string): number {
  let hash = 7;
  for (let index = 0; index < color.length; index += 1) {
    hash = (hash * 31 + color.charCodeAt(index)) % 216;
  }
  return 16 + hash;
}

/** A theme that styles text with real escape codes and counts every styling call. */
export function countingTheme(): { theme: Theme; calls: () => number; reset: () => void } {
  let calls = 0;
  const theme = {
    fg: (color: string, text: string) => {
      calls += 1;
      return sgr(`38;5;${colorCode(color)}`, "39", text);
    },
    bg: (color: string, text: string) => {
      calls += 1;
      return sgr(`48;5;${colorCode(color)}`, "49", text);
    },
    bold: (text: string) => {
      calls += 1;
      return sgr("1", "22", text);
    },
  };
  return {
    theme: theme as unknown as Theme,
    calls: () => calls,
    reset: () => {
      calls = 0;
    },
  };
}
