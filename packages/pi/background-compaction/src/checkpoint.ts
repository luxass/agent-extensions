import type { compact, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildSessionProjection,
  findCutPoint,
  prepareBranchEntries,
} from "@earendil-works/pi-coding-agent";

type Preparation = Parameters<typeof compact>[0];

export function preparationStart(threshold: number) {
  return Math.ceil(threshold - Math.min(60_000, threshold * 0.35));
}

export function inPreparationWindow(tokens: number, threshold: number) {
  return tokens >= preparationStart(threshold) && tokens < threshold;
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
): Preparation | undefined {
  const { entries } = buildSessionProjection(branch);
  const previous = entries[0]?.sourceEntry;
  // findCutPoint reads raw entries. Let Pi handle rewritten context itself.
  if (entries.some((entry) => entry.sourceEntry.type === "context_edit")) return undefined;

  const history = entries.filter((entry) => entry.sourceEntry.type !== "compaction");
  const sources = history.map((entry) => entry.sourceEntry);
  const cut = findCutPoint(sources, 0, sources.length, settings.keepRecentTokens);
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
