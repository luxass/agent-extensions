import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

type UsageEntry = Extract<SessionEntry, { type: "usage" }>;
type AgentMessage = SessionMessageEntry["message"];
type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;
type UserMessage = Extract<AgentMessage, { role: "user" }>;

export type Usage = UsageEntry["usage"];

/**
 * Where a usage record came from. All but `agent` are the sources Pi adds to its own session
 * totals. `agent` is an agent run saved by @luxass/pi-subagents, which Pi's totals leave out.
 */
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
  /** Model id, tool name, usage kind, or agent task name. */
  label: string;
  provider?: string;
  model?: string;
  timestamp: number;
  usage: Usage;
  /** Entry id of the user prompt this record belongs to. */
  turnId?: string;
  /** Tool names requested by an assistant message. */
  toolCalls: string[];
  stopReason?: string;
  onBranch: boolean;
}

export interface Turn {
  id: string;
  /** 1-based position among all prompts, in the order they were sent. */
  index: number;
  prompt: string;
  timestamp: number;
  records: UsageRecord[];
  totals: UsageTotals;
  toolCalls: number;
  onBranch: boolean;
}

export interface ModelStat {
  key: string;
  provider?: string;
  model: string;
  totals: UsageTotals;
}

export interface ToolStat {
  name: string;
  calls: number;
  errors: number;
  durationMs: number;
  /** Usage the tool reported for its own nested model calls. Exact. */
  nested: UsageTotals;
  /** Even split of each calling request's cost across its tool calls. An estimate. */
  share: number;
}

export interface Analysis {
  total: UsageTotals;
  bySource: Map<UsageSource, UsageTotals>;
  records: UsageRecord[];
  /** Records by `entryId`, for opening a request without a search. */
  recordsById: ReadonlyMap<string, UsageRecord>;
  turns: Turn[];
  /** Turns by `id`, for opening a prompt without a search. */
  turnsById: ReadonlyMap<string, Turn>;
  models: ModelStat[];
  tools: ToolStat[];
  /** Requests that used tokens but report zero cost, usually because pricing is unknown. */
  unpriced: number;
  /** Cost of requests that ended with an error or were aborted. */
  failedCost: number;
  failedCount: number;
  /** Cost recorded outside the current session branch. Zero when only that branch is analyzed. */
  offBranchCost: number;
  firstTimestamp?: number;
  lastTimestamp?: number;
}

/** Starts a new set of totals at zero. Every grouping in `analyze()` uses one. */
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

function promptText(message: UserMessage): string {
  const raw =
    typeof message.content === "string"
      ? message.content
      : message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join(" ");
  const collapsed = raw.replace(/\s+/g, " ").trim();
  return collapsed || "(empty prompt)";
}

/** Treat records with tokens and zero cost as unpriced, even if the provider charged nothing. */
export function isPriced(usage: Usage): boolean {
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return tokens === 0 || usage.cost.total > 0;
}

function toolCallNames(message: AssistantMessage): string[] {
  if (!Array.isArray(message.content)) return [];
  return message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : []));
}

/**
 * Native usage kind and legacy custom entry type written by @luxass/pi-subagents.
 * Each run uses one format, depending on which Pi APIs are available.
 */
const SUBAGENT_USAGE_KIND = "pi-subagents";
const SUBAGENT_USAGE_ENTRY_TYPE = "subagents-usage";

/**
 * The fields of a `subagents-usage` entry that the cost explorer reads. pi-subagents owns the
 * full shape as `SubagentRunUsage`, and it saves Pi's own usage record in `usage`.
 */
interface SubagentUsageEntryData {
  /** The agent's task name. */
  name: string;
  provider: string;
  model: string;
  usage: Usage;
}

/** Read one usage record without building a prompt, branch or tool index. */
export function usageRecordForEntry(
  entry: SessionEntry,
  turnId?: string,
  onBranch = true,
): UsageRecord | undefined {
  const timestamp = parseTimestamp(entry.timestamp);
  const base = { entryId: entry.id, timestamp, turnId, toolCalls: [], onBranch };
  if (entry.type === "usage") {
    const isSubagent = entry.kind === SUBAGENT_USAGE_KIND;
    return {
      ...base,
      source: isSubagent ? "agent" : "usage",
      label: isSubagent ? (entry.note ?? entry.kind) : entry.kind,
      provider: entry.provider,
      model: entry.model,
      usage: entry.usage,
    };
  }
  if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
    return { ...base, source: entry.type, label: entry.type, usage: entry.usage };
  }
  if (entry.type === "custom" && entry.customType === SUBAGENT_USAGE_ENTRY_TYPE) {
    const run = entry.data as SubagentUsageEntryData;
    return {
      ...base,
      source: "agent",
      label: run.name,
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
      label: message.model,
      provider: message.provider,
      model: message.model,
      timestamp: message.timestamp || timestamp,
      usage: message.usage,
      toolCalls: toolCallNames(message),
      stopReason: message.stopReason,
    };
  }
  if (message.role === "toolResult" && message.usage) {
    return {
      ...base,
      source: "tool",
      label: message.toolName,
      timestamp: message.timestamp || timestamp,
      usage: message.usage,
    };
  }
  return undefined;
}

/**
 * Builds every view of the session from its entries.
 *
 * Accounting follows Pi's `/session` totals: assistant messages, tool results with
 * nested usage, usage entries, and compaction or branch summaries that report usage.
 * Agent runs from both native usage and legacy custom entries appear under Agents.
 */
export function analyze(
  entries: readonly SessionEntry[],
  branchIds: ReadonlySet<string>,
): Analysis {
  const total = createUsageTotals();
  const bySource = new Map<UsageSource, UsageTotals>();
  const records: UsageRecord[] = [];
  const turns = new Map<string, Turn>();
  const models = new Map<string, ModelStat>();
  const tools = new Map<string, ToolStat>();
  // Entries are append-only, so a parent always comes before its children.
  const turnOf = new Map<string, string | undefined>();

  let unpriced = 0;
  let failedCost = 0;
  let failedCount = 0;
  let offBranchCost = 0;

  const toolStat = (name: string): ToolStat => {
    let stat = tools.get(name);
    if (!stat) {
      stat = { name, calls: 0, errors: 0, durationMs: 0, nested: createUsageTotals(), share: 0 };
      tools.set(name, stat);
    }
    return stat;
  };

  const addRecord = (record: UsageRecord): void => {
    records.push(record);
    addUsage(total, record.usage);

    let sourceTotals = bySource.get(record.source);
    if (!sourceTotals) {
      sourceTotals = createUsageTotals();
      bySource.set(record.source, sourceTotals);
    }
    addUsage(sourceTotals, record.usage);

    const modelKey = record.model
      ? `${record.provider ?? "unknown"}/${record.model}`
      : `(${SOURCE_LABELS[record.source].toLowerCase()})`;
    let modelStat = models.get(modelKey);
    if (!modelStat) {
      modelStat = {
        key: modelKey,
        provider: record.provider,
        model: record.model ?? SOURCE_LABELS[record.source],
        totals: createUsageTotals(),
      };
      models.set(modelKey, modelStat);
    }
    addUsage(modelStat.totals, record.usage);

    if (!isPriced(record.usage)) unpriced += 1;
    if (!record.onBranch) offBranchCost += record.usage.cost.total;

    const turn = record.turnId ? turns.get(record.turnId) : undefined;
    if (turn) {
      turn.records.push(record);
      addUsage(turn.totals, record.usage);
      turn.toolCalls += record.toolCalls.length;
    }
  };

  for (const entry of entries) {
    const parentTurn = entry.parentId ? turnOf.get(entry.parentId) : undefined;
    const onBranch = branchIds.has(entry.id);
    if (entry.type === "message" && entry.message.role === "user") {
      turnOf.set(entry.id, entry.id);
      turns.set(entry.id, {
        id: entry.id,
        index: turns.size + 1,
        prompt: promptText(entry.message),
        timestamp: parseTimestamp(entry.timestamp),
        records: [],
        totals: createUsageTotals(),
        toolCalls: 0,
        onBranch,
      });
      continue;
    }

    turnOf.set(entry.id, parentTurn);

    const record = usageRecordForEntry(entry, parentTurn, onBranch);
    if (record) addRecord(record);
    if (record?.source === "assistant") {
      if (record.stopReason === "error" || record.stopReason === "aborted") {
        failedCost += record.usage.cost.total;
        failedCount += 1;
      }
      const calls = record.toolCalls;
      const share = calls.length > 0 ? record.usage.cost.total / calls.length : 0;
      for (const name of calls) {
        const stat = toolStat(name);
        stat.calls += 1;
        stat.share += share;
      }
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      const message = entry.message;
      const stat = toolStat(message.toolName);
      if (message.isError) stat.errors += 1;
      stat.durationMs += message.durationMs ?? 0;
      if (message.usage) addUsage(stat.nested, message.usage);
    }
  }

  const ordered = records.toSorted((left, right) => left.timestamp - right.timestamp);

  return {
    total,
    bySource,
    records: ordered,
    recordsById: new Map(ordered.map((record) => [record.entryId, record])),
    turns: [...turns.values()],
    turnsById: turns,
    models: [...models.values()].toSorted(
      (left, right) => right.totals.cost.total - left.totals.cost.total,
    ),
    tools: [...tools.values()].toSorted(
      (left, right) =>
        right.share + right.nested.cost.total - (left.share + left.nested.cost.total),
    ),
    unpriced,
    failedCost,
    failedCount,
    offBranchCost,
    firstTimestamp: ordered[0]?.timestamp,
    lastTimestamp: ordered.at(-1)?.timestamp,
  };
}
