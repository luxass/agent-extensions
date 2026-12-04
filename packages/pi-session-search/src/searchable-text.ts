/**
 * Turns raw session entries into the text that /find and /find-all search.
 *
 * This module runs on pi's main thread and inside the index worker, so it must
 * use erasable TypeScript only and must not import pi packages. It reads entries
 * as plain JSON because the worker parses session files itself.
 */

/** What kind of conversation content a searchable item holds. */
export type ItemKind = "user" | "assistant" | "toolCall" | "toolResult" | "shell";

/** One searchable piece of a session entry. An assistant entry can yield several. */
export interface SearchableItem {
  entryId: string;
  parentId: string | null;
  /** Position among the items of the same entry. Stable for a given entry. */
  part: number;
  kind: ItemKind;
  /** Tool name for toolCall and toolResult items. */
  toolName?: string;
  text: string;
  /** Milliseconds since the epoch. 0 when the entry has no usable timestamp. */
  timestamp: number;
}

/** Tool arguments that best describe a call, in priority order. Shown first. */
const PRIMARY_ARGUMENT_KEYS = [
  "command",
  "path",
  "file_path",
  "filePath",
  "pattern",
  "query",
  "url",
  "code",
  "prompt",
  "task",
  "description",
  "action",
  "name",
];

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTimestamp(entry: JsonObject, message: JsonObject | undefined): number {
  if (typeof entry.timestamp === "string") {
    const parsed = Date.parse(entry.timestamp);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (message && typeof message.timestamp === "number" && Number.isFinite(message.timestamp)) {
    return message.timestamp;
  }
  return 0;
}

/** Joins the text blocks of message content. Images and thinking are skipped. */
function textBlocks(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (isObject(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n\n");
}

function formatArgumentValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/**
 * Formats a tool call as "name primary-argument" followed by the other
 * arguments as "key: value" lines, so the most telling argument leads.
 */
export function formatToolCall(name: string, args: unknown): string {
  if (!isObject(args)) {
    return name;
  }
  const keys = Object.keys(args);
  let primaryKey = PRIMARY_ARGUMENT_KEYS.find((key) => typeof args[key] === "string");
  if (primaryKey === undefined) {
    primaryKey = keys.find((key) => typeof args[key] === "string");
  }

  const lines: string[] = [];
  lines.push(primaryKey === undefined ? name : `${name} ${args[primaryKey] as string}`);
  for (const key of keys) {
    if (key === primaryKey || args[key] === undefined) {
      continue;
    }
    lines.push(`${key}: ${formatArgumentValue(args[key])}`);
  }
  return lines.join("\n");
}

/**
 * Extracts the searchable items of one session entry.
 * Returns an empty list for entries without searchable text, such as model
 * changes, labels, compactions, and malformed lines.
 */
export function extractSearchableItems(entry: unknown): SearchableItem[] {
  if (!isObject(entry) || entry.type !== "message" || typeof entry.id !== "string") {
    return [];
  }
  const message = entry.message;
  if (!isObject(message)) {
    return [];
  }

  const entryId = entry.id;
  const parentId = typeof entry.parentId === "string" ? entry.parentId : null;
  const timestamp = readTimestamp(entry, message);
  const items: SearchableItem[] = [];
  const add = (kind: ItemKind, text: string, toolName?: string): void => {
    if (text.trim() === "") {
      return;
    }
    const item: SearchableItem = { entryId, parentId, part: items.length, kind, text, timestamp };
    if (toolName !== undefined) {
      item.toolName = toolName;
    }
    items.push(item);
  };

  switch (message.role) {
    case "user": {
      add("user", textBlocks(message.content));
      break;
    }
    case "assistant": {
      add("assistant", textBlocks(message.content));
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (isObject(block) && block.type === "toolCall" && typeof block.name === "string") {
            add("toolCall", formatToolCall(block.name, block.arguments), block.name);
          }
        }
      }
      break;
    }
    case "toolResult": {
      const toolName = typeof message.toolName === "string" ? message.toolName : undefined;
      add("toolResult", textBlocks(message.content), toolName);
      break;
    }
    case "bashExecution": {
      if (typeof message.command === "string") {
        const output = typeof message.output === "string" ? message.output : "";
        add("shell", output === "" ? `!${message.command}` : `!${message.command}\n${output}`);
      }
      break;
    }
    default:
      break;
  }
  return items;
}
