import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

import { requestSessionPins } from "../../session-search/src/pin-integration.ts";
import registerPins from "../src/index.ts";

test("search discovers pins only for the active session and stale pickers cannot write", () => {
  const subscriptions = new Map<string, (data: unknown) => void>();
  const events: ExtensionAPI["events"] = {
    on(channel, handler) {
      subscriptions.set(channel, handler);
      return () => subscriptions.delete(channel);
    },
    emit(channel, data) {
      subscriptions.get(channel)?.(data);
    },
  };
  assert.equal(requestSessionPins(events, "current"), undefined);
  const history: SessionEntry[] = [
    {
      type: "message",
      id: "one",
      parentId: null,
      timestamp: "2026-01-01T10:00:00Z",
      message: { role: "user", content: "Hello", timestamp: 0 },
    },
  ];
  const lifecycle = new Map<string, (event: unknown, ctx: ExtensionContext) => void>();
  registerPins({
    events,
    registerCommand() {},
    registerShortcut() {},
    on(name: string, handler: (event: unknown, ctx: ExtensionContext) => void) {
      lifecycle.set(name, handler);
    },
    appendEntry(customType: string, data: unknown) {
      history.push({
        type: "custom",
        customType,
        data,
        id: String(history.length),
        timestamp: "2026-01-01T10:00:00Z",
        parentId: null,
      });
    },
  } as unknown as ExtensionAPI);
  const ctx = {
    sessionManager: {
      getSessionId: () => "current",
      getEntries: () => history,
      getEntry: (id: string) => history.find((entry) => entry.id === id),
    },
  } as unknown as ExtensionContext;
  lifecycle.get("session_start")?.({}, ctx);
  assert.equal(requestSessionPins(events, "other"), undefined);
  const pins = requestSessionPins(events, "current");
  assert.ok(pins);
  assert.throws(() => pins.toggle("unknown"), /Cannot pin/);
  pins.toggle("one");
  assert.deepEqual([...pins.ids], ["one"]);
  assert.ok(requestSessionPins(events, "current")?.ids.has("one"));
  lifecycle.get("session_shutdown")?.({}, ctx);
  assert.equal(requestSessionPins(events, "current"), undefined);
  assert.throws(() => pins.toggle("one"), /switching sessions/);
  assert.equal(history.length, 2);
});
