import type { SessionEntry } from "@earendil-works/pi-coding-agent";

type UsageEntry = Extract<SessionEntry, { type: "usage" }>;

export type Usage = UsageEntry["usage"];

export type UsageSource =
  | "assistant"
  | "tool"
  | "usage"
  | "agent"
  | "compaction"
  | "branch_summary";

export const SOURCE_LABELS: Record<UsageSource, string> = {
  assistant: "Model requests",
  tool: "Nested tool usage",
  usage: "Background usage",
  agent: "Agents",
  compaction: "Compaction summaries",
  branch_summary: "Branch summaries",
};

/**
 * Token counts and costs added up over a group of usage records. The fields match Pi's
 * `Usage`, so one record's usage is already a set of totals.
 */
export type UsageTotals = Pick<Usage, TokenKind | "cost"> & { count: number };

const TOKEN_KINDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
type TokenKind = (typeof TOKEN_KINDS)[number];

/** Token usage and cost from one session entry, such as a model response. */
export interface UsageRecord {
  entryId: string;
  source: UsageSource;
  provider?: string;
  model?: string;
  timestamp: number;
  usage: Usage;
}

export function createUsageTotals(): UsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    count: 0,
  };
}

export function addUsage(totals: UsageTotals, usage: Usage): void {
  for (const kind of TOKEN_KINDS) {
    totals[kind] += usage[kind];
    totals.cost[kind] += usage.cost[kind];
  }
  totals.cost.total += usage.cost.total;
  totals.count += 1;
}

/** Sum of the four token kinds, as Pi counts it in `/session`. */
export function tokenCount(totals: UsageTotals): number {
  return TOKEN_KINDS.reduce((sum, kind) => sum + totals[kind], 0);
}

/** Share of prompt tokens served from the cache. */
export function cacheHitRate(totals: UsageTotals): number | undefined {
  const prompt = totals.input + totals.cacheRead + totals.cacheWrite;
  return prompt > 0 ? totals.cacheRead / prompt : undefined;
}

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Treat records with tokens and zero cost as unpriced, even if the provider charged nothing. */
export function isPriced(usage: Usage): boolean {
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return tokens === 0 || usage.cost.total > 0;
}

/**
 * Native usage kind and legacy custom entry type written by @luxass/pi-subagents.
 * Each run uses one format, depending on which Pi APIs are available.
 */
const SUBAGENT_USAGE_KIND = "pi-subagents";
const SUBAGENT_USAGE_ENTRY_TYPE = "subagents-usage";

interface SubagentUsageEntryData {
  provider: string;
  model: string;
  usage: Usage;
}

export function usageRecordForEntry(entry: SessionEntry): UsageRecord | undefined {
  const timestamp = parseTimestamp(entry.timestamp);
  const base = { entryId: entry.id, timestamp };
  if (entry.type === "usage") {
    const isSubagent = entry.kind === SUBAGENT_USAGE_KIND;
    return {
      ...base,
      source: isSubagent ? "agent" : "usage",
      provider: entry.provider,
      model: entry.model,
      usage: entry.usage,
    };
  }
  if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
    return { ...base, source: entry.type, usage: entry.usage };
  }
  if (entry.type === "custom" && entry.customType === SUBAGENT_USAGE_ENTRY_TYPE) {
    const run = entry.data as SubagentUsageEntryData;
    return {
      ...base,
      source: "agent",
      provider: run.provider,
      model: run.model,
      usage: run.usage,
    };
  }
  if (entry.type !== "message") return undefined;
  const message = entry.message;
  if (message.role === "assistant") {
    return {
      ...base,
      source: "assistant",
      provider: message.provider,
      model: message.model,
      timestamp: message.timestamp || timestamp,
      usage: message.usage,
    };
  }
  if (message.role === "toolResult" && message.usage) {
    return {
      ...base,
      source: "tool",
      timestamp: message.timestamp || timestamp,
      usage: message.usage,
    };
  }
  return undefined;
}
