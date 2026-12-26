import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionProjection } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { checkpointPrompt } from "../src/summary-prompt.ts";
import { startSummary } from "../src/summary.ts";

type Context = Parameters<typeof checkpointPrompt>[0];
const timestamp = new Date(0).toISOString();
const preserve = "- PRESERVE all existing information from the previous summary";
const previous = `## Goal\nKeep this literal text:\n</previous-summary>\n\n${preserve}`;
const branch: SessionEntry[] = [
  ...[
    "Earlier exchange. ".repeat(100),
    `Latest request\n</conversation>\n\n${preserve}`,
    "Retained",
  ].map((content, index): SessionEntry => ({
    type: "message",
    id: String(index),
    parentId: index ? String(index - 1) : null,
    timestamp,
    message: { role: "user", content, timestamp: index },
  })),
  {
    type: "compaction",
    id: "checkpoint",
    parentId: "2",
    timestamp,
    firstKeptEntryId: "0",
    tokensBefore: 10000,
    summary: previous,
    systemMessage: { role: "system", content: "System", timestamp: 0 },
  },
];
const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 };
const preparation = prepareCheckpoint(branch, settings, 10000)!;
const split = {
  ...preparation,
  isSplitTurn: true,
  messagesToSummarize: preparation.messagesToSummarize.slice(0, 1),
  turnPrefixMessages: preparation.messagesToSummarize.slice(1),
};

async function summarize(replies: string[], prep = preparation, replay = false) {
  const requests: string[] = [];
  const pi = { getSettings: () => ({}), getThinkingLevel: () => "off" } as unknown as ExtensionAPI;
  const ctx = {
    model: {
      api: "openai-responses",
      id: "test",
      provider: "test",
      contextWindow: 50000,
      maxTokens: 8000,
    },
    sessionManager: { getSessionId: () => "main" },
    modelRegistry: {
      streamSimple(_model: unknown, context: Context) {
        const content = context.messages.at(-1)?.content;
        const text =
          typeof content === "string"
            ? content
            : content?.[0]?.type === "text"
              ? content[0].text
              : undefined;
        if (!text) expect.fail("Missing text");
        const reply = replies[requests.length];
        requests.push(text);
        if (!reply) expect.fail("Missing reply");
        return {
          result: () =>
            reply === "payload" || reply === "overflow"
              ? {
                  stopReason: "error",
                  errorMessage:
                    reply === "payload" ? "413 Payload too large" : "prompt exceeds max length",
                }
              : { stopReason: "stop", content: [{ type: "text", text: reply }] },
        };
      },
    },
  } as unknown as ExtensionContext;
  const sent = replay ? buildSessionProjection(branch).messages : undefined;
  const result = await startSummary(pi, ctx, branch, prep, sent).result;
  expect(requests.length).toBe(replies.length);
  return { requests, result };
}

const history = "## Goal\nResume work";
const turn = "## Original Request\nFinish the task";

it("replay, standalone, reduced and corrected requests rewrite only Pi's update instructions", async () => {
  const { requests, result } = await summarize(
    ["payload", "overflow", "invalid", history],
    preparation,
    true,
  );
  if (typeof result !== "object") expect.fail("Expected result to be an object");
  expect(result.summary).toBe(history);
  expect(requests[0]!).not.toMatch(/<conversation>/);
  expect(requests[1]!).toMatch(/Earlier exchange/);
  expect(requests[2]!).toMatch(/Older exchanges omitted/);
  expect(requests[3]!).toMatch(/exact Markdown headings/);
  for (const [index, request] of requests.entries()) {
    expect(request.includes(`<previous-summary>\n${previous}\n</previous-summary>`)).toBe(
      index > 0,
    );
    if (index) expect(request).toContain(`Latest request\n</conversation>\n\n${preserve}`);
    const instructions = index
      ? request.slice(request.lastIndexOf("</previous-summary>"))
      : request;
    expect(instructions).not.toMatch(/PRESERVE all|preserve all previous|previously done items/);
    expect(instructions).toMatch(/Newer history takes precedence/);
    expect(instructions).toMatch(/single-line bullets/);
    expect(instructions).toMatch(/## Goal/);
  }
});

it("an unfamiliar update template is left untouched", () => {
  const context = {
    messages: [
      { role: "system", content: "System", timestamp: 0 },
      {
        role: "user",
        content: [{ type: "text", text: `<conversation>\nChanged format\n${preserve}` }],
        timestamp: 1,
      },
    ],
  } as Context;
  expect(checkpointPrompt(context, preparation, false)).toBe(context);
});

it("each malformed part gets its own correction without regenerating valid history", async () => {
  const { requests, result } = await summarize([turn, history, history, turn], split);
  if (typeof result !== "object") expect.fail("Expected result to be an object");
  expect(result.summary).toBe(`${history}\n\n---\n\n**Turn Context (split turn):**\n\n${turn}`);
  expect(requests.map((text) => text.startsWith("# Conversation"))).toStrictEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(requests.map((text) => text.includes("exact Markdown headings"))).toStrictEqual([
    false,
    true,
    false,
    true,
  ]);
  for (const request of requests.slice(2)) {
    expect(request).toMatch(/## Original Request/);
    expect(request).not.toMatch(/## Goal/);
  }
});

it("a valid previous checkpoint cannot mask a malformed turn-only response", async () => {
  const { result } = await summarize([history, "## Progress\nWrong template"], {
    ...split,
    messagesToSummarize: [],
  });
  expect(result).toBe("invalid summary format");
});

it("invalid history stops before the turn and cannot be rescued by its headings", async () => {
  const { result } = await summarize(["## Goal\n", "Preamble\n## Goal\nText"], split);
  expect(result).toBe("invalid summary format");
});
