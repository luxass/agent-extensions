import type { compact, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildSessionProjection,
  findCutPoint,
  prepareBranchEntries,
} from "@earendil-works/pi-coding-agent";

type Preparation = Parameters<typeof compact>[0];

export function preparationStart(threshold: number, cycleStart = 0) {
  const remaining = Math.max(0, threshold - cycleStart);
  return Math.ceil(threshold - Math.min(60_000, remaining / 2));
}

export function firstPromptTokens(branch: SessionEntry[], model: string) {
  const start = branch.findLastIndex((entry) => entry.type === "compaction");
  for (let i = start + 1; i < branch.length; i++) {
    const entry = branch[i];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const { provider, model: id, stopReason, usage } = entry.message;
    if (`${provider}/${id}` !== model || stopReason === "aborted" || stopReason === "error")
      continue;
    const input = usage.input + usage.cacheRead + usage.cacheWrite;
    if (input > 0) return input;
  }
  return 0;
}

export function unchangedPrefix(ids: string[], branch: SessionEntry[]) {
  return (
    ids.every((id, index) => branch[index]?.id === id) &&
    branch
      .slice(ids.length)
      .every((entry) => entry.type !== "compaction" && entry.type !== "context_edit")
  );
}

// Pi exposes compact(), but not its internal prepareCompaction(). Use the
// projected history, not raw JSONL order: a previous checkpoint precedes its tail.
export function prepareCheckpoint(
  branch: SessionEntry[],
  settings: Preparation["settings"],
  tokensBefore: number,
  anchorId?: string,
): Preparation | undefined {
  const { entries } = buildSessionProjection(branch);
  const previous = entries[0]?.sourceEntry;
  // findCutPoint reads raw entries. Let Pi handle rewritten context itself.
  if (entries.some((entry) => entry.sourceEntry.type === "context_edit")) return undefined;

  const history = entries.filter((entry) => entry.sourceEntry.type !== "compaction");
  const sources = history.map((entry) => entry.sourceEntry);
  // For a warm automatic snapshot, summarize the exact input preceding
  // the measured reply. Keep the reply and all subsequent tool results together.
  const cut = anchorId
    ? {
        firstKeptEntryIndex: sources.findIndex(
          (entry) =>
            entry.id === anchorId && entry.type === "message" && entry.message.role === "assistant",
        ),
        isSplitTurn: false,
        turnStartIndex: -1,
      }
    : findCutPoint(sources, 0, sources.length, settings.keepRecentTokens);
  const boundary = sources[cut.firstKeptEntryIndex];
  if (!boundary || cut.firstKeptEntryIndex === 0) return undefined;

  const prefix = history.slice(0, cut.firstKeptEntryIndex);
  const split = cut.isSplitTurn ? cut.turnStartIndex : prefix.length;
  const messages = (items: typeof prefix) =>
    items.flatMap((entry) => entry.messages.filter((message) => message.role !== "system"));
  const messagesToSummarize = messages(prefix.slice(0, split));
  const turnPrefixMessages = messages(prefix.slice(split));
  if (!messagesToSummarize.length && !turnPrefixMessages.length) return undefined;

  const { fileOps } = prepareBranchEntries(sources.slice(0, prefix.length));
  if (previous?.type === "compaction") {
    const details = previous.details;
    if (details && typeof details === "object") {
      if ("readFiles" in details && Array.isArray(details.readFiles)) {
        for (const path of details.readFiles) if (typeof path === "string") fileOps.read.add(path);
      }
      if ("modifiedFiles" in details && Array.isArray(details.modifiedFiles)) {
        for (const path of details.modifiedFiles)
          if (typeof path === "string") fileOps.edited.add(path);
      }
    }
  }

  return {
    settings,
    tokensBefore,
    fileOps,
    messagesToSummarize,
    turnPrefixMessages,
    previousSummary: previous?.type === "compaction" ? previous.summary : undefined,
    isSplitTurn: cut.isSplitTurn,
    firstKeptEntryId: boundary.id,
  };
}
