import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ModelRuntime,
  ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("the side session gets the resolved model and thinking level", async () => {
  const { sdk, created } = fakeSdk();

  const session = await createSideSession({
    ctx,
    model: SIDE_MODEL,
    thinkingLevel: "low",
    thread: [],
    tools: ["read"],
    sdk,
  });

  expect(session).toBe(FAKE_SESSION);
  expect(created).toHaveLength(1);
  expect(created[0]?.model).toBe(SIDE_MODEL);
  expect(created[0]?.thinkingLevel).toBe("low");
  expect(created[0]?.tools).toStrictEqual(["read"]);
});

it("without a model the side session leaves the choice to Pi", async () => {
  const { sdk, created } = fakeSdk();

  await createSideSession({
    ctx,
    model: undefined,
    thinkingLevel: "off",
    thread: [],
    tools: [],
    sdk,
  });

  expect(created[0]?.model).toBeUndefined();
  expect(created[0]?.thinkingLevel).toBe("off");
  expect(created[0]?.tools).toStrictEqual([]);
});

it("only events that change the popover ask for a render", () => {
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

  expect(trackSideEvent(pending, thinking)).toBe(false);
  expect(trackSideEvent(pending, answering)).toBe(true);
  expect(pending.text).toBe("Because");
  expect(trackSideEvent(pending, answering)).toBe(false);
  expect(trackSideEvent(pending, toolStart)).toBe(true);
  expect(pending.tools).toStrictEqual([
    { id: "call-1", name: "read", detail: "src/index.ts", status: "running" },
  ]);
  expect(trackSideEvent(pending, toolEnd)).toBe(true);
  expect(pending.tools[0]?.status).toBe("done");
  expect(trackSideEvent(pending, toolEnd)).toBe(false);
  expect(trackSideEvent(pending, { type: "agent_start" })).toBe(false);
  expect(trackSideEvent(undefined, answering)).toBe(false);
});
