import type { SessionMessageEntry } from "@earendil-works/pi-coding-agent";

export function sessionEntry(id: string, parentId: string | null) {
  return { id, parentId, timestamp: new Date(0).toISOString() };
}

export function user(id: string, parentId: string | null, content = id.repeat(100), timestamp = 0) {
  return {
    ...sessionEntry(id, parentId),
    type: "message",
    message: { role: "user", content, timestamp },
  } satisfies SessionMessageEntry;
}

type AssistantMessage = Extract<SessionMessageEntry["message"], { role: "assistant" }>;

export function assistant(id: string, parentId: string, input: number) {
  const message: AssistantMessage = {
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
  };
  return { ...sessionEntry(id, parentId), type: "message", message } satisfies SessionMessageEntry;
}
