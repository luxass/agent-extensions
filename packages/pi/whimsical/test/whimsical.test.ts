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
  emit("session_start", { reason: "startup" });
  return emit;
}

const reply = { message: { role: "assistant", usage: { totalTokens: 500_000 } } };

it("compaction clears the old token count before the next greeting", () => {
  const emit = startSession();
  emit("message_end", reply);
  emit("session_compact");

  expect(emit("turn_start")).toBe("Where did we leave that bookmark?");
  expect(emit("turn_start")!).not.toMatch(/Half a million/);
});

it("switching sessions resets milestones", () => {
  const emit = startSession();
  emit("message_end", reply);
  expect(emit("turn_start")!).toMatch(/Half a million/);

  emit("session_start", { reason: "new" });
  emit("message_end", reply);

  expect(emit("turn_start")!).toMatch(/Half a million/);
});

it("turn milestones count across agent runs in the same session", () => {
  const emit = startSession({ timeOfDay: false });
  for (let turn = 1; turn < 42; turn++) emit("turn_start");
  emit("agent_end");
  expect(emit("turn_start")).toMatch(/answer to life/);
});

it("a model change gets one message", () => {
  const emit = startSession();
  emit("model_select", { source: "cycle" });

  expect(emit("turn_start")!).toMatch(/thinking cap/);
  expect(emit("turn_start")!).not.toMatch(/thinking cap/);
});

it("event reactions can be turned off", () => {
  const emit = startSession({ events: false });
  emit("session_compact");

  expect(emit("turn_start")).not.toBe("Where did we leave that bookmark?");
});

it("reacts to the tenth read, not the ninth", () => {
  const emit = startSession();
  const read = { toolName: "read", isError: false };
  for (let i = 0; i < 9; i++) emit("tool_execution_end", read);
  expect(emit("turn_start")).not.toMatch(/neighborhood/);
  emit("tool_execution_end", read);
  expect(emit("turn_start")).toMatch(/neighborhood/);
});

it.each(["agent_end", "session_shutdown"])("%s clears the working message", (end) => {
  const emit = startSession();
  expect(emit("turn_start")).toBeTruthy();
  expect(emit(end)).toBeUndefined();
});
