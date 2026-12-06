import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AgentSession,
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ModelRuntime,
  ResourceLoader,
} from "@earendil-works/pi-coding-agent";

import { createSideSession, type SideSessionOptions, type SideSessionSdk } from "../src/session.ts";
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
