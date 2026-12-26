import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildSessionProjection,
  compact,
  convertToLlm,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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
if (!preparation) expect.fail("Missing preparation");

interface Scenario {
  diagnostic?: { route: string };
  cacheRead?: number;
  blockImages?: boolean;
  api?: string;
  entries?: SessionEntry[];
  prep?: Preparation;
  contextWindow?: number;
  callTool?: boolean;
  maxTokens?: number;
  overflowAt?: number;
  rejection?: string;
  supportsImages?: boolean;
  stopReason?: "stop" | "aborted" | "length";
}

async function summarize(
  transcript: Transcript | undefined,
  {
    diagnostic,
    cacheRead,
    blockImages = false,
    api = "openai-responses",
    entries = branch,
    prep = preparation,
    contextWindow = 500000,
    callTool,
    maxTokens = 65536,
    overflowAt,
    rejection = "context_length_exceeded",
    supportsImages = false,
    stopReason = "stop",
  }: Scenario = {},
) {
  const requests: {
    messages: Parameters<Stream>[1]["messages"];
    options: NonNullable<Parameters<Stream>[2]>;
  }[] = [];
  const model = {
    api,
    id: "test",
    provider: "test",
    contextWindow: 500000,
    maxTokens,
    input: supportsImages ? ["text", "image"] : ["text"],
  };
  const ctx = {
    sessionManager: { getSessionId: () => "main-key" },
    model,
    getContextUsage: () => ({ contextWindow }),
    modelRegistry: {
      streamSimple(...[target, context, options]: Parameters<Stream>) {
        if (!options) expect.fail("Missing options");
        expect(target.maxTokens).toBe(options.maxTokens);
        expect(options.maxRetries).toBeUndefined();
        requests.push({ messages: context.messages, options });
        if (requests.length === overflowAt) {
          return {
            result: () => ({ stopReason: "error", errorMessage: rejection }),
          };
        }
        return {
          result: () => ({
            usage:
              cacheRead === undefined
                ? undefined
                : { input: 100, cacheWrite: 0, cacheRead, output: 5 },
            content: callTool
              ? [{ type: "toolCall", name: "read" }]
              : [
                  {
                    type: "text",
                    text: JSON.stringify(context.messages.at(-1)).includes("## Original Request")
                      ? "## Original Request\nSummary"
                      : "## Goal\nSummary",
                  },
                ],
            stopReason,
          }),
        };
      },
    },
  } as unknown as ExtensionContext;
  if (!prep || !ctx.model) expect.fail("Expected a checkpoint and a model");
  const controller = new AbortController();
  const stream = summaryStream(
    ctx,
    transcript,
    entries,
    prep,
    SettingsManager.inMemory({ images: { blockImages } }),
    diagnostic,
  );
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
  expect(result.firstKeptEntryId).toBe(prep.firstKeptEntryId);
  const calls = prep.isSplitTurn && prep.messagesToSummarize.length ? 2 : 1;
  expect(requests.length).toBe(calls + (overflowAt ? 1 : 0));
  expect(model.maxTokens).toBe(maxTokens);
  for (const request of requests) expect(request.options.signal).toBe(controller.signal);
  return requests;
}

function summaryInstruction(request: Awaited<ReturnType<typeof summarize>>[number]) {
  const content = request.messages.at(-1)?.content;
  if (typeof content !== "string") expect.fail("Expected content to be a string");
  return content;
}

function assertNative(requests: Awaited<ReturnType<typeof summarize>>) {
  for (const { messages, options } of requests) {
    expect(options.cacheRetention).toBe("none");
    expect(options.sessionId).not.toBe("main-key");
    expect(options.toolChoice).toBeUndefined();
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages)).toMatch(/<conversation>|# Conversation/);
  }
}

it("replays the whole input, including retained messages but not the new response or results", async () => {
  const entries = [...branch, ...afterInput];
  const anchored = prepareCheckpoint(entries, settings, 10000, "c");
  if (!anchored) expect.fail("Missing anchored");
  for (const prep of [preparation, anchored]) {
    const [request] = await summarize(structuredClone(sent), { entries, prep });
    if (!request) expect.fail("Missing request");
    expect(request.messages.slice(0, -1)).toStrictEqual(sent);
    const instruction = summaryInstruction(request);
    expect(instruction).toMatch(/Do NOT continue/);
    expect(instruction).toMatch(/## Goal/);
    expect(instruction).toMatch(/Additional focus: Keep filenames/);
    expect(instruction).not.toMatch(/Decoy|Retained input|Later result/);
  }
});

it("reports the actual request route independently of cached token counts", async () => {
  const diagnostic = { route: "" };
  await summarize(sent, { diagnostic, cacheRead: 1000 });
  expect(diagnostic.route).toBe("replay · cache hit");
  await summarize(sent, { diagnostic, cacheRead: 0 });
  expect(diagnostic.route).toBe("replay · cache miss");
  await summarize(sent, { diagnostic });
  expect(diagnostic.route).toBe("replay · cache usage unavailable");
  await summarize(sent.slice(0, 1), { diagnostic });
  expect(diagnostic.route).toBe("standalone · captured transcript mismatch");
  await summarize(sent, { diagnostic, api: "other" });
  expect(diagnostic.route).toBe("standalone · incompatible adapter or transport");
  await summarize(sent, { diagnostic, contextWindow: 11001 });
  expect(diagnostic.route).toBe("standalone · request exceeds budget");
  await summarize(sent, { diagnostic, overflowAt: 1, cacheRead: 0 });
  expect(diagnostic.route).toBe("standalone · provider rejected replay");
});

it("replay preserves request-only context before the exact saved conversation", async () => {
  const entries = [...branch, ...afterInput];
  const prep = prepareCheckpoint(entries, settings, 10000, "c");
  if (!prep) expect.fail("Missing prep");
  const local = {
    role: "custom" as const,
    customType: "request-note",
    display: false,
    timestamp: 123,
    content: "Request-local instructions",
  };
  const transcript = [system, local, ...sent.slice(1)];
  const [request] = await summarize(transcript, { entries, prep, contextWindow: 20000 });
  if (!request) expect.fail("Missing request");
  expect(request.messages.slice(0, -1)).toStrictEqual(convertToLlm(transcript));
  expect(request.options.sessionId).toBe("main-key");
  expect(request.options.maxTokens ?? 0).toBeGreaterThan(4000);
  expect(summaryInstruction(request)).not.toMatch(/Request-local instructions/);
  for (const changed of [
    [{ ...system, content: "changed" }, ...transcript.slice(1)],
    [system, local, ...sent.slice(2)],
    [system, sent[1]!, local, sent[2]!],
    [system, ...sent.slice(1), local],
    [system, { ...local, display: true }, ...sent.slice(1)],
    [system, { role: "user" as const, content: "extra", timestamp: 1 }, ...sent.slice(1)],
    [system, local, sent[1]!, { role: "user" as const, content: "modified", timestamp: 2 }],
  ])
    assertNative(await summarize(changed, { entries, prep }));
});

it("a tool result in the captured input stays in the request, unlike one added later", async () => {
  const entries = [...branch, ...afterInput];
  const transcript = buildSessionProjection(entries).messages;
  const [request] = await summarize(transcript, { entries });
  if (!request) expect.fail("Missing request");
  expect(request.messages.slice(0, -1)).toStrictEqual(transcript);
  expect(summaryInstruction(request)).not.toMatch(/Later result/);
});

it("routes matching requests without continuing the agent's transport or forcing a cache TTL", async () => {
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
    if (!request) expect.fail("Missing request");
    const { options } = request;
    expect(options.toolChoice, api).toBe("none");
    expect(options.maxRetries).toBeUndefined();
    expect(options.disableContinuation).toBe(true);
    expect(options.transport).toBe(api.includes("codex") ? "sse" : undefined);
    if (api.startsWith("google-")) {
      expect(options.sessionId).not.toBe("main-key");
      expect(options.cacheRetention).toBe("none");
    } else {
      expect(options.sessionId).toBe("main-key");
      expect(options.cacheRetention).toBeUndefined();
    }
  }
});

it("uses measured input rather than counting a large tool result received after the request", async () => {
  const entries = [...branch, ...afterInput];
  const prep = prepareCheckpoint(entries, settings, 19000, "c");
  if (!prep) expect.fail("Missing prep");
  const [replay] = await summarize(sent, { entries, prep, contextWindow: 20000 });
  expect(replay?.options.sessionId).toBe("main-key");
  expect(replay?.options.maxTokens ?? 0).toBeGreaterThan(4000);
});

it("fits output to the actual request, effective window and model ceiling", async () => {
  const [replay] = await summarize(sent, { contextWindow: 20000 });
  const [native] = await summarize(undefined, { contextWindow: 20000 });
  if (!replay || !native) expect.fail("Expected replay and native requests");
  expect(replay.options.toolChoice).toBe("none");
  if (!(replay.options.maxTokens && replay.options.maxTokens < 20000 - 10000 - 4096))
    expect.fail("Expected the replay to respect the output budget");
  expect(
    native.options.maxTokens && native.options.maxTokens > replay.options.maxTokens,
  ).toBeTruthy();
  expect(native.options.maxTokens).toBeLessThan(20000 - 4096);
  for (const transcript of [sent, undefined]) {
    expect((await summarize(transcript))[0]?.options.maxTokens).toBe(65536);
    expect((await summarize(transcript, { maxTokens: 2048 }))[0]?.options.maxTokens).toBe(2048);
  }
});

it("a rejected replay switches to Pi's standalone request without leaking routing options", async () => {
  const [replay, fallback] = await summarize(sent, {
    api: "openai-codex-responses",
    overflowAt: 1,
  });
  if (!replay || !fallback) expect.fail("Expected replay and fallback requests");
  expect(replay.messages.slice(0, -1)).toStrictEqual(sent);
  assertNative([fallback]);
  expect(fallback.options.transport).toBeUndefined();
  expect(fallback.options.disableContinuation).toBeUndefined();
  expect(JSON.stringify(fallback.messages)).not.toMatch(/Retained input/);
});

it("reduces oversized native input before sending and preserves the previous checkpoint", async () => {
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
  expect(text).toMatch(
    /Older exchanges omitted.*Latest request.*Decoy.*<previous-summary>.*Prior checkpoint.*Keep filenames/,
  );
  expect(text).not.toMatch(/OldOld/);
  expect(prep.messagesToSummarize[1]?.content).toBe(latest);
  await expect(
    summarize(undefined, {
      prep: { ...prep, messagesToSummarize: prep.messagesToSummarize.slice(0, 1) },
      contextWindow: 11000,
    }),
  ).rejects.toThrow(/does not fit/);
});

it("only the rejected split request is reduced, preserving Pi's turn template", async () => {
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
  expect(retry).toMatch(
    /Keep the latest request.*start.*shortened.*diagnosis.*## Original Request/,
  );
  expect(retry).not.toMatch(/Ledger/);
});

it("partial results cannot become checkpoints or trigger size recovery", async () => {
  await expect(summarize(sent, { stopReason: "length" })).rejects.toThrow(/token cap/);
  await expect(summarize(sent, { stopReason: "aborted" })).rejects.toThrow(/aborted/);
});

it("Pi rejects a tool call even if the provider ignores toolChoice", async () => {
  await expect(summarize(sent, { callTool: true })).rejects.toThrow(/attempted to call a tool/);
});

it("disabled, unsupported, edited, omitted or oversized inputs preserve the native request", async () => {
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

for (const role of ["user", "toolResult"] as const) {
  it(`replays a measured ${role} image unchanged and falls back only on a media rejection`, async () => {
    const content = [{ type: "image" as const, data: "AA==", mimeType: "image/png" }];
    const image: SessionEntry = {
      type: "message",
      id: "image",
      parentId: role === "user" ? "b" : "c",
      timestamp: time,
      message:
        role === "user"
          ? { role, content, timestamp: 4 }
          : { role, content, timestamp: 4, toolName: "read", toolCallId: "call", isError: false },
    };
    const prior = role === "user" ? branch : [...branch, afterInput[0]!];
    const transcript = buildSessionProjection([...prior, image]).messages;
    const entries = [...prior, image, { ...afterInput[0]!, id: "reply", parentId: "image" }];
    const prep = prepareCheckpoint(entries, settings, 10001, "reply");
    if (!prep) expect.fail("Missing prep");
    const scenario = { entries, prep, supportsImages: true };
    const [replay] = await summarize(transcript, scenario);
    if (!replay) expect.fail("Missing replay");
    expect(replay.messages.slice(0, -1)).toStrictEqual(convertToLlm(transcript));
    expect(replay.options.sessionId).toBe("main-key");
    expect(replay.options.toolChoice).toBe("none");
    assertNative(await summarize(transcript, { ...scenario, supportsImages: false }));
    const diagnostic = { route: "" };
    const blocked = await summarize(transcript, { ...scenario, blockImages: true, diagnostic });
    assertNative(blocked);
    expect(JSON.stringify(blocked)).not.toMatch(/AA==/);
    expect(diagnostic.route).toBe("standalone · images disabled");
    const changed = structuredClone(transcript);
    const last = changed.at(-1);
    if (!(last?.role === "user" || last?.role === "toolResult"))
      expect.fail("Expected a user or tool result message");
    last.content = [{ ...content[0]!, data: "AQ==" }];
    assertNative(await summarize(changed, scenario));
    const [, fallback] = await summarize(transcript, {
      ...scenario,
      overflowAt: 1,
      rejection: "Too many images",
    });
    if (!fallback) expect.fail("Missing fallback");
    assertNative([fallback]);
    expect(JSON.stringify(fallback.messages)).not.toMatch(/AA==/);
    await expect(
      summarize(transcript, { ...scenario, overflowAt: 1, rejection: "provider unavailable" }),
    ).rejects.toThrow(/provider unavailable/);
  });
}

it("cache replay matches the edited prompt, never the unedited transcript", async () => {
  const edited: SessionEntry[] = [
    ...branch,
    {
      type: "context_edit",
      id: "omit",
      parentId: "b",
      timestamp: time,
      targetId: "b",
      replacement: null,
    },
    {
      type: "context_edit",
      id: "replace",
      parentId: "omit",
      timestamp: time,
      targetId: "a",
      replacement: { content: "Updated ledger" },
    },
  ];
  const entries = [...edited, { ...afterInput[0]!, parentId: "replace" }];
  const prep = prepareCheckpoint(entries, settings, 10001, "c");
  if (!prep) expect.fail("Missing prep");
  const current = buildSessionProjection(edited).messages;
  const [request] = await summarize(current, { entries, prep });
  if (!request) expect.fail("Expected a summary request");
  expect(request.options.sessionId).toBe("main-key");
  expect(request.messages.slice(0, -1)).toStrictEqual(current);
  expect(JSON.stringify(request.messages)).not.toMatch(/Decoy|Retained input/);
  assertNative(await summarize(sent, { entries, prep }));
});

it("replays the projected checkpoint exactly once, without an uncached second copy", async () => {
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
  if (!request) expect.fail("Missing request");
  expect(request.messages.slice(0, -1)).toStrictEqual(convertToLlm(transcript));
  const instruction = summaryInstruction(request);
  expect(instruction).not.toMatch(/Old checkpoint|<previous-summary>/);
  expect(JSON.stringify(request.messages).split("Old checkpoint")).toHaveLength(2);
  expect(instruction).toMatch(/Update the earlier checkpoint/);
  assertNative(
    await summarize(transcript, { entries, prep: { ...prep, previousSummary: "Edited" } }),
  );
});

it("uses Pi's partial-turn template but keeps both requests native for mixed splits", async () => {
  const prep = {
    ...preparation,
    isSplitTurn: true,
    messagesToSummarize: [],
    turnPrefixMessages: sent.slice(1, 2),
  };
  const [request] = await summarize(sent, { prep });
  if (!request) expect.fail("Missing request");
  expect(request.messages.slice(0, -1)).toStrictEqual(sent);
  expect(summaryInstruction(request)).toMatch(/## Original Request/);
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
