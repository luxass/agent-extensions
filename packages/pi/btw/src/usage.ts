import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface BtwUsageRecord {
  kind: "btw";
  provider: AssistantMessage["provider"];
  model: AssistantMessage["model"];
  usage: AssistantMessage["usage"];
  note: "Side question" | "Summary";
}

/** Records a new side request in the main session on Pi versions with native usage entries. */
export function recordBtwUsage(
  pi: ExtensionAPI,
  message: AssistantMessage,
  note: BtwUsageRecord["note"],
): void {
  const { provider, model, usage } = message;
  if (!(usage.input || usage.output || usage.cacheRead || usage.cacheWrite || usage.cost.total)) {
    return;
  }
  // The SDK version used to type-check this extension predates appendUsage.
  const host = pi as ExtensionAPI & { appendUsage?: (record: BtwUsageRecord) => void };
  host.appendUsage?.({ kind: "btw", provider, model, usage, note });
}
