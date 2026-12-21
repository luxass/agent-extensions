import type { compact } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";

type Preparation = Parameters<typeof compact>[0];
type Context = Parameters<NonNullable<Parameters<typeof compact>[7]>>[1];

export const checkpointInstructions = [
  "Write a concise checkpoint for the next agent. Use short, single-line bullets and the supplied headings.",
  "Keep user requirements, decisions and reasons, active work, blockers, next actions and essential completed work.",
  "Quote unresolved requests exactly. Preserve relevant amounts, identifiers, paths, commands, errors and URLs verbatim.",
  "Record whether changes are uncommitted, committed, pushed, under review or merged.",
  "Prefer references to at most 15 essential files over details recoverable from code. Omit setup instructions, environment details and edit logs.",
  "Return only the checkpoint. Do not mention compaction, continue the task or call tools.",
].join(" ");

export const updateIntro =
  "The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.";
const checkpointUpdate = `Rewrite the previous checkpoint as one concise summary, not a running log. Newer history takes precedence. Remove stale details, resolved blockers and answered questions. Do not copy wrapper tags.

Use this EXACT format:

## Goal
[Current objective in one or two sentences]
## Constraints & Preferences
- [Applicable user requirements]
## Progress
### Done
- [x] [Relevant outcomes only]
### In Progress
- [ ] [Active work]
### Blocked
- [Open blockers and why]
## Key Decisions
- [Decision and reason]
## Next Steps
1. [Next actions in order]
## Critical Context
- [Essential references and facts not easily recovered]`;

function rewriteUpdate(text: string, { previousSummary, messagesToSummarize }: Preparation) {
  if (!previousSummary || !text.startsWith("<conversation>\n")) return text;
  // Match all serialized data before looking for Pi's template. Delimiters in
  // the conversation or previous checkpoint are never instruction boundaries.
  const conversation = serializeConversation(convertToLlm(messagesToSummarize));
  const prefix = `<conversation>\n${conversation}\n</conversation>\n\n<previous-summary>\n${previousSummary}\n</previous-summary>\n\n${updateIntro}\n\n`;
  if (!text.startsWith(prefix)) return text;
  const focus = text.indexOf("\n\nAdditional focus: ", prefix.length);
  const template = text.slice(prefix.length, focus < 0 ? undefined : focus);
  if (
    !template.startsWith(
      "Update the existing structured summary with new information. RULES:\n- PRESERVE all existing information from the previous summary\n",
    ) ||
    !template.includes("\n\nUse this EXACT format:\n\n## Goal\n") ||
    !template.endsWith(
      "Keep each section concise. Preserve exact file paths, function names, and error messages.",
    )
  )
    return text;
  return prefix + checkpointUpdate + (focus < 0 ? "" : text.slice(focus));
}

export function checkpointPrompt(context: Context, preparation: Preparation, correct: boolean) {
  const [system, prompt] = context.messages;
  if (
    context.messages.length !== 2 ||
    system?.role !== "system" ||
    prompt?.role !== "user" ||
    !Array.isArray(prompt.content) ||
    prompt.content.length !== 1
  )
    return context;
  const block = prompt.content[0];
  if (block?.type !== "text") return context;
  let text = rewriteUpdate(block.text, preparation);
  if (correct)
    text +=
      "\n\nReturn only the requested structured summary. Use the exact Markdown headings in the template.";
  if (text === block.text) return context;
  return {
    ...context,
    messages: [system, { ...prompt, content: [{ ...block, text }] }],
  } satisfies Context;
}
