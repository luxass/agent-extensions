import { contentText, type ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

export type TestToolResult = ToolResultMessage & { args: unknown; text: string };

export interface TestPiRun {
  readonly events: readonly AgentSessionEvent[];
  readonly toolResults: readonly TestToolResult[];
}

/**
 * Pair the submitted arguments with the finalized result, after extension hooks.
 * Parallel calls can finish in a different order than they started.
 */
export function collectToolResults(events: readonly AgentSessionEvent[]): TestToolResult[] {
  const inputs = new Map<string, unknown>();
  const results: TestToolResult[] = [];
  for (const event of events) {
    if (event.type === "tool_execution_start") inputs.set(event.toolCallId, event.args);
    if (event.type !== "message_end" || event.message.role !== "toolResult") continue;
    const message = event.message;
    results.push({
      ...message,
      args: inputs.get(message.toolCallId),
      text: contentText(message.content, "\n"),
    });
  }
  return results;
}
