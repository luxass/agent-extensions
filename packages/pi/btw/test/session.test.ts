import assert from "node:assert/strict";
import { test } from "node:test";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ModelRuntime,
  ResourceLoader,
} from "@earendil-works/pi-coding-agent";

import {
  createSideSession,
  trackSideEvent,
  type BtwState,
  type SideSessionOptions,
  type SideSessionSdk,
} from "../src/session.ts";
import { SIDE_MODEL } from "./fake-pi.ts";

const FAKE_SESSION = { id: "side" } as unknown as AgentSession;

/** A Pi SDK that records what createAgentSession receives instead of starting a session. */
function fakeSdk(): { sdk: SideSessionSdk; created: CreateAgentSessionOptions[] } {
  const created: CreateAgentSessionOptions[] = [];
  const sdk: SideSessionSdk = {
    async loadResources() {
      return {} as ResourceLoader;
    },
    async createModelRuntime() {
      return {} as ModelRuntime;
    },
    async createAgentSession(options) {
      created.push(options);
      return { session: FAKE_SESSION } as CreateAgentSessionResult;
    },
  };
  return { sdk, created };
}

function assistantUpdate(content: AssistantMessage["content"]): AgentSessionEvent {
  const message = { role: "assistant", content } as AssistantMessage;
  return { type: "message_update", message } as AgentSessionEvent;
}

const ctx = {
  cwd: "/project",
  sessionManager: { getBranch: () => [] },
  modelRegistry: { getRegisteredProviderIds: () => [] },
} as unknown as SideSessionOptions["ctx"];

test("the side session gets the resolved model and thinking level", async () => {
  const { sdk, created } = fakeSdk();

  const session = await createSideSession({
    ctx,
    model: SIDE_MODEL,
    thinkingLevel: "low",
    thread: [],
    tools: ["read"],
    sdk,
  });

  assert.equal(session, FAKE_SESSION);
  assert.equal(created.length, 1);
  assert.equal(created[0]?.model, SIDE_MODEL);
  assert.equal(created[0]?.thinkingLevel, "low");
  assert.deepEqual(created[0]?.tools, ["read"]);
});

test("without a model the side session leaves the choice to Pi", async () => {
  const { sdk, created } = fakeSdk();

  await createSideSession({
    ctx,
    model: undefined,
    thinkingLevel: "off",
    thread: [],
    tools: [],
    sdk,
  });

  assert.equal(created[0]?.model, undefined);
  assert.equal(created[0]?.thinkingLevel, "off");
});

test("only events that change the popover ask for a render", () => {
  const pending: NonNullable<BtwState["pending"]> = { question: "Why?", text: "", tools: [] };
  const thinking = assistantUpdate([{ type: "thinking", thinking: "Hmm" }]);
  const answering = assistantUpdate([
    { type: "thinking", thinking: "Hmm" },
    { type: "text", text: "Because" },
  ]);
  const toolStart = {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "read",
    args: { path: "src/index.ts" },
  } as AgentSessionEvent;
  const toolEnd = {
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "read",
    result: {},
    isError: false,
  } as AgentSessionEvent;

  assert.equal(trackSideEvent(pending, thinking), false);
  assert.equal(trackSideEvent(pending, answering), true);
  assert.equal(pending.text, "Because");
  assert.equal(trackSideEvent(pending, answering), false);
  assert.equal(trackSideEvent(pending, toolStart), true);
  assert.deepEqual(pending.tools, [
    { id: "call-1", name: "read", detail: "src/index.ts", status: "running" },
  ]);
  assert.equal(trackSideEvent(pending, toolEnd), true);
  assert.equal(pending.tools[0]?.status, "done");
  assert.equal(trackSideEvent(pending, toolEnd), false);
  assert.equal(trackSideEvent(pending, { type: "agent_start" }), false);
  assert.equal(trackSideEvent(undefined, answering), false);
});
