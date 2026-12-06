import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";

/** Identifies this extension's native usage entries in the main session. */
export const SUBAGENT_USAGE_KIND = "pi-subagents";

/** Custom entry type for one run's usage on hosts without `pi.appendUsage`. */
export const SUBAGENT_USAGE_ENTRY = "subagents-usage";

/** What one agent run used. A run that used no tokens saves none. */
export interface SubagentRunUsage {
  sessionId: string;
  id: string;
  name: string;
  agentType: string;
  /** Counts starts and continuations of the agent, from 1. */
  run: number;
  provider: string;
  model: string;
  /** The sum of every model reply in the run, with Pi's cost for each. */
  usage: Usage;
}

type SubagentUsageRecord = Pick<
  Extract<SessionEntry, { type: "usage" }>,
  "kind" | "provider" | "model" | "usage" | "note"
>;

type SubagentReplyUsage = Pick<AssistantMessage, "provider" | "model" | "usage">;

/** Returns a writer for finalized replies, or undefined when Pi needs the legacy subtotal. */
export function createSubagentReplyUsageWriter(
  pi: ExtensionAPI,
): ((name: string, reply: SubagentReplyUsage) => void) | undefined {
  // The workspace types predate Pi 1.8. Detect the API on the running host.
  const host = pi as ExtensionAPI & { appendUsage?: (record: SubagentUsageRecord) => void };
  if (typeof host.appendUsage !== "function") return undefined;
  const appendUsage = host.appendUsage.bind(host);
  return (name, { provider, model, usage }) => {
    if (!hasSubagentUsage(usage)) return;
    appendUsage({ kind: SUBAGENT_USAGE_KIND, provider, model, usage, note: name });
  };
}

/** A usage total that starts at zero. */
export function emptySubagentUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** Whether a usage total holds any tokens. A reply stopped before it began reports none. */
export function hasSubagentUsage(usage: Usage): boolean {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0;
}

/** Adds one model reply's usage to a run's total. */
export function addSubagentUsage(total: Usage, usage: Usage): void {
  total.input += usage.input;
  total.output += usage.output;
  total.cacheRead += usage.cacheRead;
  total.cacheWrite += usage.cacheWrite;
  total.totalTokens += usage.totalTokens;
  total.cost.input += usage.cost.input;
  total.cost.output += usage.cost.output;
  total.cost.cacheRead += usage.cost.cacheRead;
  total.cost.cacheWrite += usage.cost.cacheWrite;
  total.cost.total += usage.cost.total;
}
