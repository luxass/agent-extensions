import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { summarize } from "../src/session.ts";
import { recordBtwUsage } from "../src/usage.ts";
import { SIDE_MODEL } from "./fake-pi.ts";

const COST = { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 };
const ANSWER: AssistantMessage = {
  role: "assistant",
  api: "openai-completions",
  provider: SIDE_MODEL.provider,
  model: SIDE_MODEL.id,
  content: [{ type: "text", text: "A short summary." }],
  usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0, totalTokens: 35, cost: COST },
  stopReason: "stop",
  timestamp: 0,
};

const thread = [
  {
    question: "Why?",
    answer: {
      ...ANSWER,
      content: [{ type: "text" as const, text: "The file is missing." }],
      usage: { ...ANSWER.usage, input: 50, totalTokens: 75 },
    },
  },
];

function fakeUsageHost() {
  const records: unknown[] = [];
  const host = {
    appendUsage(record: unknown) {
      records.push(record);
    },
  } as unknown as ExtensionAPI;
  return { host, records };
}

function fakeSummaryContext(response: AssistantMessage): Pick<ExtensionContext, "modelRegistry"> {
  return {
    modelRegistry: {
      async complete() {
        return response;
      },
    } as unknown as ExtensionContext["modelRegistry"],
  };
}

it("side replies report actual model usage, including tool calls and interrupted replies", () => {
  const { host, records } = fakeUsageHost();
  const toolRound: AssistantMessage = { ...ANSWER, stopReason: "toolUse" };
  const interrupted: AssistantMessage = {
    ...ANSWER,
    stopReason: "aborted",
    usage: { ...ANSWER.usage, output: 2, totalTokens: 32 },
  };

  recordBtwUsage(host, toolRound, "Side question");
  recordBtwUsage(host, interrupted, "Side question");

  expect(records).toStrictEqual(
    [toolRound, interrupted].map((message) => ({
      kind: "btw",
      provider: message.provider,
      model: message.model,
      usage: message.usage,
      note: "Side question",
    })),
  );
});

it("empty failures produce no usage entry and older Pi versions still work", () => {
  const { host, records } = fakeUsageHost();
  recordBtwUsage(
    host,
    {
      ...ANSWER,
      stopReason: "error",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
    "Side question",
  );
  expect(records).toStrictEqual([]);
  expect(() => recordBtwUsage({} as ExtensionAPI, ANSWER, "Side question")).not.toThrow();
});

it("summary requests report their usage but do not report the old thread again", async () => {
  const { host, records } = fakeUsageHost();
  const summary = await summarize(fakeSummaryContext(ANSWER), SIDE_MODEL, thread, (response) =>
    recordBtwUsage(host, response, "Summary"),
  );

  expect(summary).toBe("A short summary.");
  expect(records).toStrictEqual([
    {
      kind: "btw",
      provider: ANSWER.provider,
      model: ANSWER.model,
      usage: ANSWER.usage,
      note: "Summary",
    },
  ]);
});

it("a failed summary reports usage before returning the error", async () => {
  const { host, records } = fakeUsageHost();
  const response: AssistantMessage = { ...ANSWER, stopReason: "error", errorMessage: "Stopped" };

  await expect(
    summarize(fakeSummaryContext(response), SIDE_MODEL, thread, (message) => {
      recordBtwUsage(host, message, "Summary");
    }),
  ).rejects.toThrow(/Stopped/);
  expect(records).toMatchObject([{ note: "Summary", usage: response.usage }]);
});
