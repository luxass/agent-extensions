import type { compact, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildSessionProjection,
  findCutPoint,
  prepareBranchEntries,
} from "@earendil-works/pi-coding-agent";

import type { Schedule } from "./scheduling.ts";

type Preparation = Parameters<typeof compact>[0];

export interface Checkpoint {
  ids: string[];
  model: string;
  threshold: number;
  keepRecentTokens: number;
  covered: number;
  idle: boolean;
}

export function validCheckpoint(
  checkpoint: Checkpoint,
  branch: SessionEntry[],
  model: string,
  schedule: Schedule,
  tokens: number,
) {
  return (
    schedule.settings.enabled &&
    checkpoint.model === model &&
    checkpoint.threshold === schedule.threshold &&
    checkpoint.keepRecentTokens === schedule.settings.keepRecentTokens &&
    tokens - checkpoint.covered <= Math.floor(checkpoint.threshold * 0.4) &&
    unchangedPrefix(checkpoint.ids, branch)
  );
}

export function createCheckpoint(
  branch: SessionEntry[],
  model: string,
  schedule: Schedule,
  tokens: number,
  idle: boolean,
) {
  const last = branch.findLast(
    (entry) => entry.type === "message" && entry.message.role === "assistant",
  );
  const anchor =
    last?.type === "message" && last.message.role === "assistant" ? last.message : undefined;
  if (
    anchor &&
    (`${anchor.provider}/${anchor.model}` !== model ||
      anchor.stopReason === "aborted" ||
      anchor.stopReason === "error")
  )
    return undefined;
  const usage = anchor?.usage;
  const measured = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
  const keepResponse = !idle && measured > 0;
  const covered = keepResponse ? measured : tokens;
  if (tokens - covered > schedule.threshold * 0.4) return undefined;
  const preparation = prepareCheckpoint(
    branch,
    schedule.settings,
    tokens,
    keepResponse ? last?.id : undefined,
  );
  if (!preparation) return undefined;
  const checkpoint: Checkpoint = {
    ids: branch.map((entry) => entry.id),
    model,
    threshold: schedule.threshold,
    keepRecentTokens: schedule.settings.keepRecentTokens,
    covered,
    idle,
  };
  return { checkpoint, preparation, anchorId: last?.id ?? branch.at(-1)?.id };
}

function unchangedPrefix(ids: string[], branch: SessionEntry[]) {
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
