import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSessionProjection, compact } from "@earendil-works/pi-coding-agent";

import { prepareCheckpoint } from "../src/checkpoint.ts";
import { summaryStream } from "../src/summary-prefix.ts";

const time = new Date(0).toISOString();
const branch: SessionEntry[] = [
  {
    type: "message",
    id: "s",
    parentId: null,
    timestamp: time,
    message: { role: "system", content: "System", timestamp: 0 },
  },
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
    message: { role: "user", content: "Do not summarize this tail.", timestamp: 2 },
  },
];
const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 };
const sent = buildSessionProjection(branch).messages;

async function summarize(transcript: typeof sent | undefined, api = "cliproxyapi-codex-responses") {
  const request = {
    messages: [] as { role: string; content: unknown }[],
    options: {} as {
      transport?: string;
      toolChoice?: string;
      sessionId?: string;
      cacheRetention?: string;
      signal?: AbortSignal;
    },
  };
  const model = { api, id: "test", provider: "crow", contextWindow: 500000 };
  const ctx = {
    sessionManager: { getSessionId: () => "main-key" },
    model,
    modelRegistry: {
      streamSimple(
        _model: unknown,
        context: { messages: typeof request.messages },
        options: typeof request.options,
      ) {
        request.messages = context.messages;
        request.options = options;
        return {
          result: () => ({ content: [{ type: "text", text: "Summary" }], stopReason: "stop" }),
        };
      },
    },
  } as unknown as ExtensionContext;
  const prep = prepareCheckpoint(branch, settings, 10000);
  assert.ok(prep && ctx.model);
  const controller = new AbortController();
  const stream = summaryStream(ctx, transcript, branch, prep);
  const result = await compact(
    prep,
    ctx.model,
    undefined,
    undefined,
    undefined,
    controller.signal,
    "off",
    stream,
  );
  assert.equal(result.firstKeptEntryId, "b");
  assert.equal(request.options.signal, controller.signal);
  return request;
}

test("summary preserves the exact prefix but not the retained tail, and isolates the transport", async () => {
  const { messages, options } = await summarize(sent);
  assert.deepEqual(messages.slice(0, 2), sent.slice(0, 2));
  assert.equal(messages.length, 3);
  assert.match(String(messages.at(-1)?.content), /## Goal/);
  assert.doesNotMatch(JSON.stringify(messages.at(-1)), /Decoy|Do not summarize this tail/);
  assert.equal(options.toolChoice, "none");
  assert.equal(options.sessionId, "main-key");
  assert.equal(options.cacheRetention, "short");
  assert.equal(options.transport, "sse");
});

test("disabled, unsupported or modified contexts preserve Pi's original summarization and routing", async () => {
  for (const request of [
    await summarize(undefined),
    await summarize(sent, "other"),
    await summarize(sent.slice(1)),
    await summarize([sent[0]!, sent[2]!]),
  ]) {
    assert.equal(request.options.cacheRetention, "none");
    assert.notEqual(request.options.sessionId, "main-key");
    assert.match(JSON.stringify(request.messages), /<conversation>/);
  }
});
