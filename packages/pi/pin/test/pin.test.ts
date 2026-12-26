import {
  initTheme,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type SessionEntry,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  stripTerminalSequences,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { expect, it } from "vitest";

import registerPins from "../src/index.ts";
import { PinList } from "../src/pin-list.ts";
import {
  pinAge,
  pinTitle,
  pinMessages,
  resolvePinMessage,
  type PinChange,
} from "../src/pin-messages.ts";
import { createPinOverlay } from "../src/pin-overlay.ts";

const timestamp = "2026-01-01T10:00:00Z";
function user(id: string, content: string): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp,
    message: { role: "user", content, timestamp: 0 },
  };
}
function change(data: unknown): SessionEntry {
  return { type: "custom", id: "meta", parentId: null, timestamp, customType: "pi-pin", data };
}

it("restore old pins across branches in append order and ignore malformed metadata", () => {
  const messages = pinMessages([
    user("aa", "first"),
    change({ targetId: "aa", pinned: true, label: "old" }),
    user("ab", "second"),
    change({ targetId: "ab", pinned: true, label: "Deploy" }),
    change({ targetId: "aa", pinned: false }),
    change({ targetId: "ab", pinned: "false" }),
  ]);
  expect(messages.map(({ id, pinned, label }) => [id, pinned, label])).toStrictEqual([
    ["ab", true, "Deploy"],
    ["aa", false, undefined],
  ]);
  expect(() => resolvePinMessage(messages, "a")).toThrow(/ambiguous/);
  expect(resolvePinMessage(messages, "aa").text).toBe("first");
});

it("the query survives tab switching and removing the last match does not close the list", () => {
  const list = new PinList(pinMessages([user("aa", "deploy"), user("ab", "other")]), false);
  list.filter("DEPLOY");
  expect(list.selected?.id).toBe("aa");
  expect(() =>
    list.toggle(() => {
      throw new Error("write failed");
    }),
  ).toThrow(/write failed/);
  expect(list.pinCount).toBe(0);
  list.toggle(() => {});
  list.switchTab();
  expect(list.selected?.id).toBe("aa");
  list.toggle(() => {});
  expect(list.visible).toHaveLength(0);
  list.switchTab();
  expect(list.visible).toHaveLength(1);
});

it("retain the selected result when clearing search and visiting the empty Pins tab", () => {
  const list = new PinList(pinMessages([user("aaa", "target"), user("bbb", "other")]), false);
  list.filter("target");
  list.filter("");
  expect(list.selected?.id).toBe("aaa");
  list.switchTab();
  expect(list.visible).toHaveLength(0);
  list.switchTab();
  expect(list.selected?.id).toBe("aaa");
});

function picker(initialId?: string) {
  initTheme("dark", false);
  const messages = pinMessages([
    user("abc123", "\x1b[2J**Preview** 👋\n\n" + "Long line\n\n".repeat(30) + "End of message"),
    user("xyz987", "Second message"),
    change({ targetId: "abc123", pinned: true, label: "\x1b[31mRelease" }),
  ]);
  let closed = false;
  const changes: string[] = [];
  const copied: string[] = [];
  const overlay = createPinOverlay({
    messages,
    pinnedOnly: Boolean(initialId),
    initialId,
    tui: { terminal: { rows: 24 }, requestRender() {} } as TUI,
    theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text } as Theme,
    keybindings: getKeybindings(),
    save(change) {
      changes.push(change.targetId);
    },
    async copy(text) {
      copied.push(text);
    },
    done() {
      closed = true;
    },
  });
  function render(width = 100) {
    const lines = overlay.render(width);
    expect(lines.length).toBeLessThanOrEqual(20);
    for (const line of lines) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(line.includes("\x1b[2J")).toBeFalsy();
    }
    return lines.map((line) => stripTerminalSequences(line)).join("\n");
  }
  return {
    render,
    changes,
    copied,
    key: (key: string) => overlay.handleInput?.(key),
    closed: () => closed,
  };
}

it("inline labels can pin, cancel edits and restore the original title", () => {
  const view = picker();
  view.key("\x12");
  for (const key of "Planning") view.key(key);
  view.key("\r");
  expect(view.render()).toMatch(/Planning/);
  view.key("\x12");
  view.key("x");
  view.key("\x1b");
  expect(view.render()).not.toMatch(/Planningx/);
  view.key("\x12");
  view.key("\x15");
  view.key("\r");
  expect(view.render()).toMatch(/Second message/);
  expect(view.changes).toStrictEqual(["xyz987", "xyz987"]);
});

it("copy sends the original Markdown without terminal escapes or the pin label", async () => {
  const view = picker("abc123");
  view.key("\x18");
  await Promise.resolve();
  expect(view.render()).toMatch(/Copied/);
  expect(view.copied[0]?.startsWith("**Preview**")).toBeTruthy();
  expect(view.copied[0]?.endsWith("End of message")).toBeTruthy();
  expect(view.closed()).toBe(false);
});

it("show saved tool output even when chat filters it out", () => {
  const entry: SessionEntry = {
    type: "message",
    id: "out",
    timestamp,
    parentId: null,
    message: {
      role: "toolResult",
      toolCallId: "tool",
      toolName: "read",
      timestamp: 0,
      isError: false,
      content: [{ type: "text", text: "file contents" }],
    },
  };
  const list = new PinList(pinMessages([entry, change({ targetId: "out", pinned: true })]), false);
  expect(list.visible).toHaveLength(0);
  list.toggleTools();
  expect(list.selected?.id).toBe("out");
  list.toggleTools();
  list.switchTab();
  expect(list.selected?.id).toBe("out");
});

it("prefer Markdown headings, respect labels and format age without a timer", () => {
  const [message] = pinMessages([user("m", "Here you go.\n## **Release** plan\nDetails")]);
  if (!message) expect.fail("Missing message");
  expect(pinTitle(message)).toBe("Release plan");
  message.label = "My label";
  expect(pinTitle(message)).toBe("My label");
  expect(pinAge(timestamp, Date.parse(timestamp) + 720000)).toBe("12m ago");
  expect(pinAge("bad timestamp")).toBe("");
});

it("live preview follows the selection in wide and stacked layouts without closing on toggle", () => {
  const view = picker();
  expect(view.render()).toMatch(/Second message/);
  view.key("\x1b[112;3u");
  view.key("\x1b[B");
  for (const width of [110, 84, 60, 36]) expect(view.render(width)).toMatch(/Preview/);
  view.key("\t");
  view.key("\x10");
  expect(view.changes).toStrictEqual(["xyz987", "abc123"]);
  expect(view.render()).toMatch(/Second message/);
  expect(view.closed()).toBe(false);
  view.key("\x1b");
  expect(view.closed()).toBe(true);
});

it("type to search, keep the query across tabs, then clear before closing", () => {
  const view = picker();
  for (const key of "release") view.key(key);
  expect(view.render()).toMatch(/abc123/);
  expect(view.render()).not.toMatch(/Second message/);
  view.key("\t");
  expect(view.render()).toMatch(/release/);
  view.key("\t");
  view.key("\x1b");
  expect(view.render()).toMatch(/Second message/);
  expect(view.closed()).toBe(false);
  view.key("\x1b");
  expect(view.closed()).toBe(true);
});

it("direct preview scrolls, ignores the old navigation key and returns to the same selection", () => {
  const view = picker("abc123");
  expect(view.render()).toMatch(/Release/);
  view.key("\x1b[F");
  expect(view.render()).toMatch(/End of message/);
  view.key("\x07");
  expect(view.closed()).toBe(false);
  view.key("\x1b");
  expect(view.render()).toMatch(/abc123/);
  expect(view.changes).toStrictEqual([]);
});

it("direct commands append metadata only and count conversation messages on the current branch", async () => {
  const history: SessionEntry[] = [user("1234", "first"), user("abcd", "second")];
  const handlers = new Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]["handler"]>();
  const changes: PinChange[] = [];
  const api: Pick<
    ExtensionAPI,
    "registerCommand" | "registerShortcut" | "on" | "appendEntry" | "events"
  > = {
    events: { on: () => () => {}, emit() {} },
    registerCommand(name, command) {
      handlers.set(name, command.handler);
    },
    registerShortcut() {},
    on() {
      return () => {};
    },
    appendEntry(type, data) {
      expect(type).toBe("pi-pin");
      changes.push(data as PinChange);
      history.push(change(data));
    },
  };
  registerPins(api as ExtensionAPI);
  const ctx = {
    sessionManager: { getEntries: () => history, getBranch: () => history.slice(0, 1) },
    ui: { notify() {} },
  } as unknown as ExtensionCommandContext;
  await handlers.get("pin")?.("1 Plan", ctx);
  await handlers.get("pin")?.("id:1234 Plan", ctx);
  await handlers.get("unpin")?.("1234", ctx);
  expect(changes).toStrictEqual([
    { targetId: "1234", pinned: true, label: "Plan" },
    { targetId: "1234", pinned: false, label: undefined },
  ]);
});
