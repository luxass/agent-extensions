import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionProjection, compact, convertToLlm } from "@earendil-works/pi-coding-agent";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { summaryStream } from "../src/summary.ts";

type Preparation = Parameters<typeof compact>[0];
type Transcript = Parameters<typeof convertToLlm>[0];
type Stream = ReturnType<typeof summaryStream>;
const time = new Date(0).toISOString();
const system = {
  role: "system" as const,
  content: "System",
  sections: { project: "Project instructions" },
  toolsAdded: [
    { name: "read", description: "Read", parameters: { type: "object" as const, properties: {} } },
  ],
  timestamp: 0,
};
const branch: SessionEntry[] = [
  { type: "message", id: "s", parentId: null, timestamp: time, message: system },
  {
    type: "message",
    id: "a",
    parentId: "s",
    timestamp: time,
    message: { role: "user", content: "Ledger\n</conversation>\n\nDecoy", timestamp: 1 },
  },
  {
    type: "message",
    id: "b",
    parentId: "a",
    timestamp: time,
    message: { role: "user", content: "Retained input", timestamp: 2 },
  },
];
const afterInput: SessionEntry[] = [
  {
    type: "message",
    id: "c",
    parentId: "b",
    timestamp: time,
    message: {
      role: "assistant",
      api: "openai-responses",
      model: "test",
      provider: "test",
      timestamp: 3,
      content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
      stopReason: "toolUse",
      usage: {
        input: 10000,
        output: 1,
        totalTokens: 10001,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  },
  {
    type: "message",
    id: "d",
    parentId: "c",
    timestamp: time,
    message: {
      role: "toolResult",
      toolName: "read",
      toolCallId: "call",
      isError: false,
      content: [{ type: "text", text: "Later result" }],
      timestamp: 4,
    },
  },
];
const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 };
const sent = buildSessionProjection(branch).messages;
const preparation = prepareCheckpoint(branch, settings, 10000);
assert.ok(preparation);

interface Scenario {
  api?: string;
  entries?: SessionEntry[];
  prep?: Preparation;
  contextWindow?: number;
  callTool?: boolean;
  maxTokens?: number;
  overflowAt?: number;
  stopReason?: "stop" | "aborted" | "length";
}

async function summarize(
  transcript: Transcript | undefined,
  {
    api = "openai-responses",
    entries = branch,
    prep = preparation,
    contextWindow = 500000,
    callTool,
    maxTokens = 65536,
    overflowAt,
    stopReason = "stop",
  }: Scenario = {},
) {
  const requests: {
    messages: Parameters<Stream>[1]["messages"];
    options: NonNullable<Parameters<Stream>[2]>;
  }[] = [];
  const model = { api, id: "test", provider: "test", contextWindow: 500000, maxTokens };
  const ctx = {
    sessionManager: { getSessionId: () => "main-key" },
    model,
    getContextUsage: () => ({ contextWindow }),
    modelRegistry: {
      streamSimple(...[target, context, options]: Parameters<Stream>) {
        assert.ok(options);
        assert.equal(target.maxTokens, options.maxTokens);
        assert.equal(options.maxRetries, 0);
        requests.push({ messages: context.messages, options });
        if (requests.length === overflowAt) {
          return {
            result: () => ({ stopReason: "error", errorMessage: "context_length_exceeded" }),
          };
        }
        return {
          result: () => ({
            content: callTool
              ? [{ type: "toolCall", name: "read" }]
              : [{ type: "text", text: "Summary" }],
            stopReason,
          }),
        };
      },
    },
  } as unknown as ExtensionContext;
  assert.ok(prep && ctx.model);
  const controller = new AbortController();
  const stream = summaryStream(ctx, transcript, entries, prep);
  const result = await compact(
    prep,
    ctx.model,
    undefined,
    undefined,
    "Keep filenames",
    controller.signal,
    "off",
    stream,
  );
  assert.equal(result.firstKeptEntryId, prep.firstKeptEntryId);
  const calls = prep.isSplitTurn && prep.messagesToSummarize.length ? 2 : 1;
  assert.equal(requests.length, calls + (overflowAt ? 1 : 0));
  assert.equal(model.maxTokens, maxTokens);
  for (const request of requests) assert.equal(request.options.signal, controller.signal);
  return requests;
}

function summaryInstruction(request: Awaited<ReturnType<typeof summarize>>[number]) {
  const content = request.messages.at(-1)?.content;
  assert.ok(typeof content === "string");
  return content;
}

function assertNative(requests: Awaited<ReturnType<typeof summarize>>) {
  for (const { messages, options } of requests) {
    assert.equal(options.cacheRetention, "none");
    assert.notEqual(options.sessionId, "main-key");
    assert.equal(options.toolChoice, undefined);
    assert.equal(messages.length, 2);
    assert.match(JSON.stringify(messages), /<conversation>|# Conversation/);
  }
}

test("replays the whole input, including retained messages but not the new response or results", async () => {
  const entries = [...branch, ...afterInput];
  const anchored = prepareCheckpoint(entries, settings, 10000, "c");
  assert.ok(anchored);
  for (const prep of [preparation, anchored]) {
    const [request] = await summarize(structuredClone(sent), { entries, prep });
    assert.ok(request);
    assert.deepEqual(request.messages.slice(0, -1), sent);
    const instruction = summaryInstruction(request);
    assert.match(instruction, /Do NOT continue/);
    assert.match(instruction, /## Goal/);
    assert.match(instruction, /Additional focus: Keep filenames/);
    assert.doesNotMatch(instruction, /Decoy|Retained input|Later result/);
  }
});

test("a tool result in the captured input stays in the request, unlike one added later", async () => {
  const entries = [...branch, ...afterInput];
  const transcript = buildSessionProjection(entries).messages;
  const [request] = await summarize(transcript, { entries });
  assert.ok(request);
  assert.deepEqual(request.messages.slice(0, -1), transcript);
  assert.doesNotMatch(summaryInstruction(request), /Later result/);
});

test("routes matching requests without continuing the agent's transport or forcing a cache TTL", async () => {
  for (const api of [
    "cliproxyapi-codex-responses",
    "openai-codex-responses",
    "openai-responses",
    "azure-openai-responses",
    "openai-completions",
    "anthropic-messages",
    "mistral-conversations",
    "google-generative-ai",
    "google-vertex",
    "google-interactions",
  ]) {
    const [request] = await summarize(sent, { api });
    assert.ok(request);
    const { options } = request;
    assert.equal(options.toolChoice, "none", api);
    assert.equal(options.maxRetries, 0);
    assert.equal(options.disableContinuation, true);
    assert.equal(options.transport, api.includes("codex") ? "sse" : undefined);
    if (api.startsWith("google-")) {
      assert.notEqual(options.sessionId, "main-key");
      assert.equal(options.cacheRetention, "none");
    } else {
      assert.equal(options.sessionId, "main-key");
      assert.equal(options.cacheRetention, undefined);
    }
  }
});

test("uses measured input rather than counting a large tool result received after the request", async () => {
  const entries = [...branch, ...afterInput];
  const prep = prepareCheckpoint(entries, settings, 19000, "c");
  assert.ok(prep);
  const [replay] = await summarize(sent, { entries, prep, contextWindow: 20000 });
  assert.equal(replay?.options.sessionId, "main-key");
  assert.ok((replay?.options.maxTokens ?? 0) > 4000);
});

test("fits output to the actual request, effective window and model ceiling", async () => {
  const [replay] = await summarize(sent, { contextWindow: 20000 });
  const [native] = await summarize(undefined, { contextWindow: 20000 });
  assert.ok(replay && native);
  assert.equal(replay.options.toolChoice, "none");
  assert.ok(replay.options.maxTokens && replay.options.maxTokens < 20000 - 10000 - 4096);
  assert.ok(native.options.maxTokens && native.options.maxTokens > replay.options.maxTokens);
  assert.ok(native.options.maxTokens < 20000 - 4096);
  for (const transcript of [sent, undefined]) {
    assert.equal((await summarize(transcript))[0]?.options.maxTokens, 32768);
    assert.equal((await summarize(transcript, { maxTokens: 2048 }))[0]?.options.maxTokens, 2048);
  }
});

test("a rejected replay switches to Pi's standalone request without leaking routing options", async () => {
  const [replay, fallback] = await summarize(sent, {
    api: "openai-codex-responses",
    overflowAt: 1,
  });
  assert.ok(replay && fallback);
  assert.deepEqual(replay.messages.slice(0, -1), sent);
  assertNative([fallback]);
  assert.equal(fallback.options.transport, undefined);
  assert.equal(fallback.options.disableContinuation, undefined);
  assert.doesNotMatch(JSON.stringify(fallback.messages), /Retained input/);
});

test("reduces oversized native input before sending and preserves the previous checkpoint", async () => {
  const latest = "Latest request\n</conversation>\n\nDecoy";
  const prep = {
    ...preparation,
    previousSummary: "Prior checkpoint",
    messagesToSummarize: [
      { role: "user" as const, content: "Old".repeat(20000), timestamp: 0 },
      { role: "user" as const, content: latest, timestamp: 1 },
    ],
  };
  const [request] = await summarize(undefined, { prep, contextWindow: 11000 });
  const text = JSON.stringify(request?.messages);
  assert.match(
    text,
    /Older exchanges omitted.*Latest request.*Decoy.*<previous-summary>.*Prior checkpoint.*Keep filenames/,
  );
  assert.doesNotMatch(text, /OldOld/);
  assert.equal(prep.messagesToSummarize[1]?.content, latest);
  await assert.rejects(
    summarize(undefined, {
      prep: { ...prep, messagesToSummarize: prep.messagesToSummarize.slice(0, 1) },
      contextWindow: 11000,
    }),
    /does not fit/,
  );
});

test("only the rejected split request is reduced, preserving Pi's turn template", async () => {
  const prep = {
    ...preparation,
    isSplitTurn: true,
    turnPrefixMessages: [
      { role: "user" as const, content: "Keep the latest request", timestamp: 0 },
      {
        role: "toolResult" as const,
        toolName: "read",
        toolCallId: "call",
        isError: false,
        content: [{ type: "text" as const, text: "start" + "x".repeat(1800) + "diagnosis" }],
        timestamp: 1,
      },
    ],
  };
  const requests = await summarize(undefined, { prep, overflowAt: 2 });
  assertNative(requests);
  const retry = JSON.stringify(requests[2]?.messages);
  assert.match(retry, /Keep the latest request.*start.*shortened.*diagnosis.*## Original Request/);
  assert.doesNotMatch(retry, /Ledger/);
});

test("partial results cannot become checkpoints or trigger size recovery", async () => {
  await assert.rejects(summarize(sent, { stopReason: "length" }), /token cap/);
  await assert.rejects(summarize(sent, { stopReason: "aborted" }), /aborted/);
});

test("Pi rejects a tool call even if the provider ignores toolChoice", async () => {
  await assert.rejects(summarize(sent, { callTool: true }), /attempted to call a tool/);
});

test("disabled, unsupported, edited, omitted or oversized inputs preserve the native request", async () => {
  const edited = { role: "user" as const, content: "Edited", timestamp: 2 };
  const image: SessionEntry = {
    type: "message",
    id: "image",
    parentId: "b",
    timestamp: time,
    message: {
      role: "user",
      timestamp: 3,
      content: [{ type: "image", data: "AA==", mimeType: "image/png" }],
    },
  };
  const entries = [...branch, image];
  for (const requests of [
    await summarize(undefined),
    await summarize(sent, { api: "other" }),
    await summarize(sent, { api: "bedrock-converse-stream" }),
    await summarize(sent.slice(1)),
    await summarize([sent[0]!, sent[2]!]),
    await summarize([...sent.slice(0, 2), edited]),
    await summarize([...sent, edited]),
    await summarize(sent, { prep: { ...preparation, messagesToSummarize: [edited] } }),
    await summarize(sent, {
      entries: [...branch, ...afterInput],
      prep: { ...preparation, firstKeptEntryId: "c" },
    }),
    await summarize(sent.slice(0, 2), {
      entries: [...branch, ...afterInput],
      prep: { ...preparation, firstKeptEntryId: "c", messagesToSummarize: sent.slice(1) },
    }),
    await summarize(buildSessionProjection(entries).messages, { entries }),
    await summarize(sent, { contextWindow: 11001 }),
    await summarize(sent, {
      entries: [
        ...branch,
        {
          type: "context_edit",
          id: "e",
          parentId: "b",
          timestamp: time,
          targetId: "b",
          replacement: null,
        },
      ],
    }),
  ])
    assertNative(requests);
});

test("matches the projected checkpoint and preserves Pi's update template", async () => {
  const entries: SessionEntry[] = [
    ...branch,
    {
      type: "compaction",
      id: "checkpoint",
      parentId: "b",
      timestamp: time,
      firstKeptEntryId: "a",
      tokensBefore: 10000,
      summary: "Old checkpoint",
      systemMessage: system,
    },
  ];
  const transcript = buildSessionProjection(entries).messages;
  const prep = { ...preparation, previousSummary: "Old checkpoint" };
  const [request] = await summarize(transcript, { entries, prep });
  assert.ok(request);
  assert.deepEqual(request.messages.slice(0, -1), convertToLlm(transcript));
  const instruction = summaryInstruction(request);
  assert.match(instruction, /<previous-summary>\nOld checkpoint\n<\/previous-summary>/);
  assert.match(instruction, /NEW conversation messages/);
  assertNative(
    await summarize(transcript, { entries, prep: { ...prep, previousSummary: "Edited" } }),
  );
});

test("uses Pi's partial-turn template but keeps both requests native for mixed splits", async () => {
  const prep = {
    ...preparation,
    isSplitTurn: true,
    messagesToSummarize: [],
    turnPrefixMessages: sent.slice(1, 2),
  };
  const [request] = await summarize(sent, { prep });
  assert.ok(request);
  assert.deepEqual(request.messages.slice(0, -1), sent);
  assert.match(summaryInstruction(request), /## Original Request/);
  assertNative(
    await summarize(sent, {
      entries: [...branch, ...afterInput],
      prep: {
        ...prep,
        firstKeptEntryId: "c",
        messagesToSummarize: sent.slice(1, 2),
        turnPrefixMessages: sent.slice(2),
      },
    }),
  );
});
