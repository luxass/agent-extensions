/**
 * Builders for synthetic pi session entries and files, and small fakes of
 * Pi's theme and TUI. Tests only write inside temporary directories made
 * with makeTempDir().
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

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

/** Distinct SGR codes per color, so styling shows in rendered output and widths stay correct. */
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
    getBgAnsi: (color: string) => `\u001b[48;5;${colorCode(color)}m`,
  };
  return {
    theme: theme as unknown as Theme,
    calls: () => calls,
    reset: () => {
      calls = 0;
    },
  };
}

/** A small fake of Pi's TUI with `rows` terminal rows that counts render requests. */
export function fakeTui(rows = 30): { tui: TUI; renderRequests: () => number } {
  let requests = 0;
  const tui = {
    terminal: { rows },
    requestRender: () => {
      requests += 1;
    },
  };
  return { tui: tui as unknown as TUI, renderRequests: () => requests };
}
