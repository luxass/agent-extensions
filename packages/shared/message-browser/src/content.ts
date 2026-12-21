/**
 * Joins text blocks with blank lines, skipping thinking and unknown blocks.
 * Search keeps empty text blocks to preserve match offsets. With placeholders,
 * previews skip empty blocks and label images and tool calls in message order.
 */
export function messageContentText(content: unknown, options?: { placeholders?: boolean }): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
      continue;
    }
    const item = block as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string") {
      if (!options?.placeholders || item.text !== "") {
        parts.push(item.text);
      }
    } else if (options?.placeholders) {
      if (item.type === "image" && typeof item.mimeType === "string") {
        parts.push(`[Image: ${item.mimeType}]`);
      } else if (item.type === "toolCall" && typeof item.name === "string") {
        parts.push(`[Tool call: ${item.name}]`);
      }
    }
  }
  return parts.join("\n\n");
}
