import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { messageContentText } from "@luxass/message-browser/content";
import { cleanForDisplay, relativeAge } from "@luxass/message-browser/display";

export const PIN_ENTRY = "pi-pin";

export interface PinChange {
  targetId: string;
  pinned: boolean;
  label?: string;
}

export interface PinMessage {
  id: string;
  role: string;
  isTool: boolean;
  text: string;
  timestamp: string;
  label?: string;
  pinned: boolean;
}

function messageText({ message }: SessionMessageEntry): string | undefined {
  if (message.role === "system") return undefined;
  if (message.role === "bashExecution") return `$ ${message.command}\n\n${message.output}`;
  if (message.role === "branchSummary" || message.role === "compactionSummary")
    return message.summary;
  return messageContentText(message.content, { placeholders: true });
}

function pinChange(data: unknown): PinChange | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  if (!("targetId" in data) || typeof data.targetId !== "string") return undefined;
  if (!("pinned" in data) || typeof data.pinned !== "boolean") return undefined;
  if ("label" in data && data.label !== undefined && typeof data.label !== "string")
    return undefined;
  return {
    targetId: data.targetId,
    pinned: data.pinned,
    label: "label" in data ? (data.label as string | undefined) : undefined,
  };
}

// Pins belong to the whole session, not the current branch. Replay in append order
// so an unpin remains effective even after navigating to an older message.
export function sessionPinChanges(entries: readonly SessionEntry[]) {
  const pins = new Map<string, PinChange>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== PIN_ENTRY) continue;
    const change = pinChange(entry.data);
    if (change?.pinned) pins.set(change.targetId, change);
    else if (change) pins.delete(change.targetId);
  }
  return pins;
}

export function pinMessages(entries: readonly SessionEntry[]): PinMessage[] {
  const pins = sessionPinChanges(entries);
  const messages: PinMessage[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const text = messageText(entry);
    if (text === undefined || !text.trim()) continue;
    const pin = pins.get(entry.id);
    messages.push({
      id: entry.id,
      role: entry.message.role === "toolResult" ? entry.message.toolName : entry.message.role,
      isTool:
        entry.message.role === "toolResult" ||
        entry.message.role === "bashExecution" ||
        (entry.message.role === "assistant" &&
          entry.message.content.some((block) => block.type === "toolCall") &&
          !entry.message.content.some((block) => block.type === "text" && block.text.trim())),
      text,
      timestamp: entry.timestamp,
      label: pin?.pinned ? pin.label : undefined,
      pinned: pin?.pinned ?? false,
    });
  }
  return messages.toReversed();
}

export function resolvePinMessage(messages: readonly PinMessage[], id: string): PinMessage {
  const exact = messages.find((message) => message.id === id);
  if (exact) return exact;
  const matches = messages.filter((message) => message.id.startsWith(id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new Error(`Message ID "${id}" is ambiguous. Use a longer ID.`);
  throw new Error(`Message "${id}" was not found. Run /pin to choose a message.`);
}

export function pinTitle(message: PinMessage): string {
  if (message.label) return pinDisplayText(message.label).replace(/\s+/g, " ").trim();
  const lines = pinDisplayText(message.text.slice(0, 2048))
    .split("\n")
    .map((line) => line.trim());
  const first = lines.find((line) => line && !line.startsWith("```"));
  const heading = lines.slice(0, 6).find((line) => /^#{1,6}\s+/.test(line));
  return (heading ?? first ?? "Message")
    .replace(/^(?:#{1,6}|[-*+>])\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

export function pinAge(timestamp: string, now = Date.now()): string {
  const age = relativeAge(Date.parse(timestamp), now);
  if (!age) return "";
  return age === "now" ? "just now" : `${age} ago`;
}

export function pinDisplayText(text: string): string {
  return cleanForDisplay(text).replace(/[\p{Cc}\p{Bidi_Control}]/gu, (char) =>
    char === "\n" ? "\n" : " ",
  );
}
