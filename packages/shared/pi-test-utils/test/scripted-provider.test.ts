import { contentText, type ToolResultMessage } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";

import { createTestPi, providerError, scriptedProvider, toolCall } from "../src/index.ts";
import { collectToolResults } from "../src/session-events.ts";

it("records a transcript per request and only the current prompt's events and results", async () => {
  const provider = scriptedProvider([
    toolCall("missing", { value: 42 }),
    async ({ lastToolResult }) => {
      expect(lastToolResult).toMatchObject({ toolName: "missing", isError: true });
      return "No such tool.";
    },
    "Next reply.",
  ]);
  await using pi = await createTestPi({ provider });
  const first = await pi.prompt("Try a missing tool.");
  expect(first.toolResults).toMatchObject([
    { toolName: "missing", args: { value: 42 }, isError: true, text: "Tool missing not found" },
  ]);
  expect(first.events.at(-1)?.type).toBe("agent_settled");
  const second = await pi.prompt("Next prompt.");
  expect(second.toolResults).toStrictEqual([]);
  expect(second.events.filter((event) => event.type === "agent_start")).toHaveLength(1);
  expect(provider.requests).toHaveLength(3);
  expect(provider.requests[0]?.messages.map((message) => message.role)).toStrictEqual([
    "system",
    "user",
  ]);
  expect(provider.requests[1]?.lastToolResult?.toolCallId).toBe(first.toolResults[0]?.toolCallId);
  expect(
    provider.requests[2]?.messages.slice(-2).map((message) => contentText(message.content)),
  ).toStrictEqual(["No such tool.", "Next prompt."]);
});

function lookupResult(toolCallId: string): ToolResultMessage {
  return {
    role: "toolResult",
    toolName: "lookup",
    toolCallId,
    isError: false,
    timestamp: 0,
    content: [],
  };
}

it("pairs results with arguments by call ID, not completion order or tool name", () => {
  const results = collectToolResults([
    { type: "tool_execution_start", toolName: "lookup", toolCallId: "a", args: { id: 1 } },
    { type: "tool_execution_start", toolName: "lookup", toolCallId: "b", args: { id: 2 } },
    { type: "message_end", message: lookupResult("b") },
    { type: "message_end", message: lookupResult("a") },
  ]);
  expect(results).toMatchObject([
    { toolCallId: "b", args: { id: 2 } },
    { toolCallId: "a", args: { id: 1 } },
  ]);
});

it("exposes an explicit provider error without retrying it", async () => {
  const provider = scriptedProvider([providerError("503 service unavailable")]);
  await using pi = await createTestPi({ provider });
  const run = await pi.prompt("Try once.");
  const reply = run.events.findLast((event) => event.type === "message_end");
  expect(reply?.message).toMatchObject({
    role: "assistant",
    stopReason: "error",
    errorMessage: "503 service unavailable",
  });
  expect(provider.requests).toHaveLength(1);
});

it("rejects unexpected provider errors instead of treating them as scripted replies", async () => {
  await using pi = await createTestPi();
  using auth = vi
    .spyOn(pi.session.modelRuntime, "getAuth")
    .mockRejectedValue(new Error("broken auth"));
  await expect(pi.prompt("Try once.")).rejects.toThrow(/Unexpected provider error: .*broken auth/);
  expect(auth).toHaveBeenCalled();
});

it("rejects the first unscripted follow-up and records its transcript", async () => {
  const provider = scriptedProvider([toolCall("missing", {})]);
  await using pi = await createTestPi({ provider });
  await expect(pi.prompt("Try a missing tool.")).rejects.toThrow("Unexpected model request #2");
  expect(provider.requests[1]?.lastToolResult?.isError).toBe(true);
});

it("reports unused steps when leaving an await using scope", async () => {
  const provider = scriptedProvider(["used", "extra"]);
  async function run() {
    await using pi = await createTestPi({ provider });
    await pi.prompt("One request.");
  }
  await expect(run()).rejects.toThrow("Unused provider steps: 1");
});

it.each(["sync", "async"])(
  "rethrows the original %s callback assertion through disposal",
  async (kind) => {
    let original: unknown;
    function fail(): never {
      try {
        expect.fail("Wrong tools in request");
      } catch (error) {
        original = error;
        throw error;
      }
    }
    async function run() {
      const provider = scriptedProvider([
        kind === "sync" ? fail : async () => fail(),
        "unreachable",
      ]);
      await using pi = await createTestPi({ provider });
      await pi.prompt("Check my tools.");
    }
    const rejected = await run().catch((error: unknown) => error);
    expect(original).toBeInstanceOf(Error);
    expect(rejected).toBe(original);
  },
);
