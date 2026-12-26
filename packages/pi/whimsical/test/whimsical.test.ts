import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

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

it("reported usage triggers a milestone without reading the session history", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();

  expect(emit("turn_start")!).toMatch(/Half a million/);
});

it("compaction clears the old token count before the next greeting", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();
  emit("session_compact");

  expect(emit("turn_start")!).toMatch(/bookmark/);
  expect(emit("turn_start")!).not.toMatch(/Half a million/);
});

it("switching sessions resets milestones", () => {
  const { emit, reportUsage } = startSession();
  reportUsage();
  emit("turn_start");
  emit("session_start", { reason: "new" });
  reportUsage();

  expect(emit("turn_start")!).toMatch(/Half a million/);
});

it("a model change gets one message", () => {
  const { emit } = startSession();
  emit("model_select", { source: "cycle" });

  expect(emit("turn_start")!).toMatch(/thinking cap/);
  expect(emit("turn_start")!).not.toMatch(/thinking cap/);
});

it("event reactions can be turned off", () => {
  const { emit } = startSession({ events: false });
  emit("session_compact");

  expect(emit("turn_start")).not.toBe("Where did we leave that bookmark?");
});

it("tool reactions use metadata alone", () => {
  const { emit } = startSession();
  for (let i = 0; i < 10; i++) emit("tool_execution_end", { toolName: "read", isError: false });

  expect(emit("turn_start")!).toMatch(/neighborhood/);
});

for (const end of ["agent_end", "session_shutdown"]) {
  it(`${end} clears the working message`, () => {
    const { emit } = startSession();
    expect(emit("turn_start")).toBeTruthy();

    expect(emit(end)).toBeUndefined();
  });
}
