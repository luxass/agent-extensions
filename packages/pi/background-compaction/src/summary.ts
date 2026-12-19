import type {
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { compact } from "@earendil-works/pi-coding-agent";

import { summaryStream } from "./summary-prefix.ts";

const continuation = [
  "Preserve exact identifiers, amounts, commands, file paths and unresolved user requirements.",
  "Record active work, blockers, the next action and which changes are uncommitted, pushed or under review.",
  "Keep prior decisions and facts unless newer messages supersede them. Mark completed work as done.",
].join(" ");

const reminder =
  "Return only the requested structured summary. Use the exact Markdown headings in the template.";

export function startSummary(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  branch: SessionEntry[],
  preparation: Parameters<typeof compact>[0],
  sent: Parameters<typeof summaryStream>[1],
) {
  const controller = new AbortController();
  const { signal } = controller;
  const model = ctx.model;
  const thinking = pi.getThinkingLevel();
  const stream = summaryStream(ctx, sent, branch, preparation);

  async function generate(): Promise<CompactionResult | undefined> {
    if (!model) return undefined;
    // One corrective request for a malformed reply, not for transport errors.
    for (const instructions of [continuation, continuation + " " + reminder]) {
      const result = await compact(
        preparation,
        model,
        undefined,
        undefined,
        instructions,
        signal,
        thinking,
        stream,
      );
      if (signal.aborted) return undefined;
      if (
        /^## (Goal|Original Request|Progress|Next Steps|Critical Context)\s*$/m.test(result.summary)
      )
        return result;
    }
    return undefined;
  }

  // A non-cooperative stream must not block a waiting turn indefinitely.
  const timeout = setTimeout(() => controller.abort(), 120_000);
  const aborted = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const result = Promise.race([generate(), aborted])
    .catch(() => undefined)
    .finally(() => clearTimeout(timeout));
  return { result, cancel: () => controller.abort() };
}
