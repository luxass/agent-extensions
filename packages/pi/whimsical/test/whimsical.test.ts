import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import whimsical from "../src/whimsical.ts";

function startSession(options = {}) {
  const handlers = new Map<string, (event: object, context: object) => void>();
  const messages: (string | undefined)[] = [];
  const context = {
    model: { contextWindow: 1_000_000 },
    ui: { setWorkingMessage: (text?: string) => messages.push(text) },
  };
  const host = {
    getSettings: () => ({ whimsical: { holidays: false, stories: false, ...options } }),
    on: (name: string, handler: (event: object, context: object) => void) =>
      handlers.set(name, handler),
  };
  whimsical(host as unknown as ExtensionAPI);

  function emit(name: string, data = {}) {
    handlers.get(name)!({ type: name, ...data }, context);
    return messages.at(-1);
  }
  function reportUsage() {
    emit("message_end", { message: { role: "assistant", usage: { totalTokens: 500_000 } } });
  }
  emit("session_start", { reason: "startup" });
  return { emit, reportUsage };
}

test("reported usage triggers a milestone without reading the session history", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();

  assert.match(emit("turn_start")!, /Half a million/);
});

test("compaction clears the old token count before the next greeting", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();
  emit("session_compact");

  assert.match(emit("turn_start")!, /bookmark/);
  assert.doesNotMatch(emit("turn_start")!, /Half a million/);
});

test("switching sessions resets milestones", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();
  emit("turn_start");
  emit("session_start", { reason: "new" });
  reportUsage();

  assert.match(emit("turn_start")!, /Half a million/);
});

test("a model change gets one message", () => {
  const { emit } = startSession();
  emit("model_select", { source: "cycle" });

  assert.match(emit("turn_start")!, /thinking cap/);
  assert.doesNotMatch(emit("turn_start")!, /thinking cap/);
});

test("event reactions can be turned off", () => {
  const { emit } = startSession({ events: false });
  emit("session_compact");

  assert.notEqual(emit("turn_start"), "Where did we leave that bookmark?");
});

test("tool reactions use metadata alone", () => {
  const { emit } = startSession();
  for (let i = 0; i < 10; i++) emit("tool_execution_end", { toolName: "read", isError: false });

  assert.match(emit("turn_start")!, /neighborhood/);
});

for (const end of ["agent_end", "session_shutdown"]) {
  test(`${end} clears the working message`, () => {
    const { emit } = startSession();
    assert.ok(emit("turn_start"));

    assert.equal(emit(end), undefined);
  });
}
