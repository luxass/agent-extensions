import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { requestSessionPins } from "../../session-search/src/pin-integration.ts";
import registerPins from "../src/index.ts";

it("search discovers pins only for the active session and stale pickers cannot write", () => {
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
  expect(requestSessionPins(events, "current")).toBeUndefined();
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
  expect(requestSessionPins(events, "other")).toBeUndefined();
  const pins = requestSessionPins(events, "current");
  if (!pins) expect.fail("Missing pins");
  expect(() => pins.toggle("unknown")).toThrow(/Cannot pin/);
  pins.toggle("one");
  expect([...pins.ids]).toStrictEqual(["one"]);
  expect(requestSessionPins(events, "current")?.ids.has("one")).toBeTruthy();
  lifecycle.get("session_shutdown")?.({}, ctx);
  expect(requestSessionPins(events, "current")).toBeUndefined();
  expect(() => pins.toggle("one")).toThrow(/switching sessions/);
  expect(history).toHaveLength(2);
});
