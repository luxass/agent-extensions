import type { compact } from "@earendil-works/pi-coding-agent";
import {
  convertToLlm,
  estimateTokens,
  serializeConversation,
} from "@earendil-works/pi-coding-agent";

type Preparation = Parameters<typeof compact>[0];
type Context = Parameters<NonNullable<Parameters<typeof compact>[7]>>[1];

// Pi's simple adapters reserve 4096 tokens for estimation error. Leave at
// least 1024 for a checkpoint rather than sending a nearly outputless request.
const margin = 4096;
const minimumOutput = 1024;

export function summaryOutputLimit(window: number, input: number, limit: number) {
  const room = window - input - margin;
  const output = Math.floor(Math.min(limit, 32768, room));
  return output >= Math.min(limit, minimumOutput) && output > 0 ? output : undefined;
}

export function summaryInputTokens(context: Context) {
  return context.messages.reduce((total, message) => total + estimateTokens(message), 0);
}

/**
 * Reduce only Pi's serialized conversation. Match the entire original block
 * so embedded delimiters cannot move the checkpoint or instructions into it.
 */
export function reduceSummaryInput(context: Context, preparation: Preparation, window: number) {
  const [system, prompt] = context.messages;
  if (
    context.messages.length !== 2 ||
    system?.role !== "system" ||
    prompt?.role !== "user" ||
    !Array.isArray(prompt.content) ||
    prompt.content.length !== 1
  )
    return undefined;
  const block = prompt.content[0];
  if (block?.type !== "text") return undefined;
  const split = block.text.startsWith("# Conversation\n");
  const start = split ? "# Conversation\n" : "<conversation>\n";
  const end = split ? "\n\n# Instructions\n" : "\n</conversation>\n\n";
  const messages = convertToLlm(
    split ? preparation.turnPrefixMessages : preparation.messagesToSummarize,
  );
  const original = serializeConversation(messages);
  if (!original || !block.text.startsWith(start + original + end)) return undefined;
  const suffix = block.text.slice(start.length + original.length);
  const overhead = estimateTokens(system) + Math.ceil((start.length + suffix.length) / 4);
  // One substantial reduction, even when the provider rejected an apparent fit.
  const target = Math.min(
    Math.floor(original.length * 0.7),
    (window - margin - minimumOutput - overhead) * 4,
  );
  if (target <= 0) return undefined;

  const exchanges: string[][] = [];
  let length = original.length;
  for (const message of messages) {
    const text = serializeConversation([message]);
    if (!text) continue;
    if (!exchanges.length || message.role === "user") exchanges.push([]);
    // Trim large tool inputs, results and replies before dropping user turns.
    // Keep both ends: failures often put the diagnosis on the last line.
    let rendered = text;
    if (length > target && message.role !== "user" && text.length > 1024) {
      const marker = "\n[message shortened]\n";
      const keep = Math.max(384, Math.floor((text.length - marker.length - (length - target)) / 2));
      rendered = text.slice(0, keep) + marker + text.slice(-keep);
      length -= text.length - rendered.length;
    }
    exchanges.at(-1)?.push(rendered);
  }
  const turns = exchanges.map((parts) => parts.join("\n\n"));
  const note = "[Older exchanges omitted]\n\n";
  let first = 0;
  while (length + (first ? note.length : 0) > target && first < turns.length - 1) {
    length -= turns[first]!.length + 2;
    first++;
  }
  const text = (first ? note : "") + turns.slice(first).join("\n\n");
  if (!text || text.length > target) return undefined;
  return {
    ...context,
    messages: [system, { ...prompt, content: [{ ...block, text: start + text + suffix }] }],
  } satisfies Context;
}
