/**
 * Builders for synthetic pi session entries and files. Tests only write
 * inside temporary directories made with makeTempDir().
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeTempDir(): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), "session-search-test-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

/** Assistant messages always carry usage; pi's footer reads it. */
const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

let clock = Date.parse("2026-01-01T00:00:00.000Z");

function nextTimestamp(): string {
  clock += 1000;
  return new Date(clock).toISOString();
}

export function header(id: string, cwd: string): Record<string, unknown> {
  return { type: "session", version: 3, id, timestamp: nextTimestamp(), cwd };
}

export function userEntry(
  id: string,
  parentId: string | null,
  text: string,
): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId,
    timestamp: nextTimestamp(),
    message: { role: "user", content: [{ type: "text", text }], timestamp: clock },
  };
}

export function assistantEntry(
  id: string,
  parentId: string | null,
  text: string,
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [],
): Record<string, unknown> {
  const content: unknown[] = [{ type: "thinking", thinking: "secret reasoning words" }];
  if (text !== "") {
    content.push({ type: "text", text });
  }
  toolCalls.forEach((call, index) => {
    content.push({
      type: "toolCall",
      id: `call-${id}-${index}`,
      name: call.name,
      arguments: call.arguments,
    });
  });
  return {
    type: "message",
    id,
    parentId,
    timestamp: nextTimestamp(),
    message: {
      role: "assistant",
      content,
      api: "test",
      provider: "test",
      model: "test",
      usage: ZERO_USAGE,
      stopReason: "stop",
      timestamp: clock,
    },
  };
}

export function toolResultEntry(
  id: string,
  parentId: string | null,
  toolName: string,
  text: string,
): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId,
    timestamp: nextTimestamp(),
    message: {
      role: "toolResult",
      toolCallId: `call-${parentId}-0`,
      toolName,
      content: [
        { type: "text", text },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ],
      isError: false,
      timestamp: clock,
    },
  };
}

export function shellEntry(
  id: string,
  parentId: string | null,
  command: string,
  output: string,
): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId,
    timestamp: nextTimestamp(),
    message: {
      role: "bashExecution",
      command,
      output,
      exitCode: 0,
      cancelled: false,
      truncated: false,
      timestamp: clock,
    },
  };
}

export function nameEntry(
  id: string,
  parentId: string | null,
  name: string,
): Record<string, unknown> {
  return { type: "session_info", id, parentId, timestamp: nextTimestamp(), name };
}

/** Moves a message entry to `time`, in both places a timestamp is read from. */
export function atTime(entry: Record<string, unknown>, time: number): Record<string, unknown> {
  const message = entry.message as Record<string, unknown>;
  return {
    ...entry,
    timestamp: new Date(time).toISOString(),
    message: { ...message, timestamp: time },
  };
}

export function toJsonl(entries: readonly unknown[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}
