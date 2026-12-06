import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionContext,
  SlashCommandInfo,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getKeybindings,
  type KeyId,
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
} from "@earendil-works/pi-tui";

import customHeader, { renderHeader } from "../src/custom-header.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type HeaderFactory = Parameters<ExtensionContext["ui"]["setHeader"]>[0];
type Model = NonNullable<ExtensionContext["model"]>;
type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** Distinct SGR codes per color, so styling shows in output and widths stay correct. */
function sgr(open: string, close: string, text: string): string {
  return `\u001b[${open}m${text}\u001b[${close}m`;
}

/** A 256-color code derived from the color's name, so it does not depend on the order of calls. */
function colorCode(color: string): number {
  let hash = 7;
  for (let index = 0; index < color.length; index += 1) {
    hash = (hash * 31 + color.charCodeAt(index)) % 216;
  }
  return 16 + hash;
}

/** A theme that styles text with real escape codes and counts every styling call. */
function countingTheme(): { theme: Theme; calls: () => number } {
  let calls = 0;
  const theme = {
    fg: (color: string, text: string) => {
      calls += 1;
      return sgr(`38;5;${colorCode(color)}`, "39", text);
    },
    bold: (text: string) => {
      calls += 1;
      return sgr("1", "22", text);
    },
  };
  return { theme: theme as unknown as Theme, calls: () => calls };
}

/** Pi's key bindings, reduced to the one the header shows. */
function keybindings(thinkingKey: KeyId): KeybindingsManager {
  return new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.thinking.cycle": { defaultKeys: thinkingKey, description: "Cycle thinking level" },
  });
}

const crowModel = { provider: "crow", id: "gpt-6.2-sol", reasoning: true } as Model;

/** The parts of Pi that the header extension uses, with the header it installed. */
interface FakeHeaderHost {
  model: Model | undefined;
  thinking: ThinkingLevel;
  commands: SlashCommandInfo[];
  /** Calls of `pi.getCommands()`, which rebuilds every command in Pi. */
  getCommandsCalls: number;
  header: Component | undefined;
  startSession(mode?: ExtensionContext["mode"]): Promise<void>;
}

function createHost(theme: Theme): FakeHeaderHost {
  const handlers = new Map<string, Handler[]>();
  const host: FakeHeaderHost = {
    model: crowModel,
    thinking: "high",
    commands: [{ name: "resources", source: "extension" } as SlashCommandInfo],
    getCommandsCalls: 0,
    header: undefined,
    async startSession(mode = "tui") {
      const ctx = {
        mode,
        cwd: "/home/me/agent-extensions",
        get model() {
          return host.model;
        },
        ui: {
          setHeader(factory: HeaderFactory) {
            host.header = factory?.(undefined as never, theme);
          },
        },
      } as unknown as ExtensionContext;
      for (const handler of handlers.get("session_start") ?? []) {
        await handler({ type: "session_start", reason: "startup" }, ctx);
      }
    },
  };
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    getThinkingLevel: () => host.thinking,
    getCommands() {
      host.getCommandsCalls += 1;
      return host.commands;
    },
  };
  customHeader(pi as unknown as ExtensionAPI);
  return host;
}

/** The header as rendered without caching, for the host's current state. */
function expectedHeader(host: FakeHeaderHost, width: number, thinkingKey = "shift+tab"): string[] {
  return renderHeader({
    theme: countingTheme().theme,
    width,
    project: "agent-extensions",
    model: host.model,
    thinking: host.thinking,
    thinkingKey,
    resources: host.commands.some((command) => command.name === "resources"),
  });
}

function installedHeader(host: FakeHeaderHost): Component {
  if (!host.header) throw new Error("The extension did not set a header.");
  return host.header;
}

let previousKeybindings: ReturnType<typeof getKeybindings>;

beforeEach(() => {
  previousKeybindings = getKeybindings();
  setKeybindings(keybindings("shift+tab"));
});

afterEach(() => {
  setKeybindings(previousKeybindings);
});

describe("custom header", () => {
  test("renders what renderHeader returns", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession();
    const header = installedHeader(host);

    for (const width of [200, 88, 63, 43, 23, 10]) {
      assert.deepEqual(header.render(width), expectedHeader(host, width), `width ${width}`);
    }
  });

  test("repeated renders style nothing and look up commands once a session", async () => {
    const counter = countingTheme();
    const host = createHost(counter.theme);
    await host.startSession();
    const header = installedHeader(host);

    const first = header.render(120);
    const callsForFirstRender = counter.calls();
    assert.ok(callsForFirstRender > 20, `first render made ${callsForFirstRender} calls`);
    for (let frame = 0; frame < 50; frame++) {
      assert.deepEqual(header.render(120), first);
    }

    assert.equal(counter.calls(), callsForFirstRender);
    assert.equal(host.getCommandsCalls, 1);
  });

  test("rebuilds when the width, model, thinking level, or key binding changes", async () => {
    const counter = countingTheme();
    const host = createHost(counter.theme);
    await host.startSession();
    const header = installedHeader(host);
    header.render(120);

    const changes: [string, () => void, KeyId?][] = [
      ["width", () => {}],
      ["model", () => (host.model = { ...crowModel, id: "gpt-7" })],
      ["reasoning", () => (host.model = { ...crowModel, id: "gpt-7", reasoning: false })],
      ["no model", () => (host.model = undefined)],
      ["model again", () => (host.model = crowModel)],
      ["thinking level", () => (host.thinking = "low")],
      ["key binding", () => setKeybindings(keybindings("ctrl+t")), "ctrl+t"],
    ];
    let width = 120;
    for (const [name, change, thinkingKey] of changes) {
      if (name === "width") width = 100;
      change();
      const before = counter.calls();
      assert.deepEqual(header.render(width), expectedHeader(host, width, thinkingKey), name);
      assert.ok(counter.calls() > before, `${name} did not rebuild the header`);
    }
  });

  test("invalidate() rebuilds the header, as a theme change does", async () => {
    const counter = countingTheme();
    const host = createHost(counter.theme);
    await host.startSession();
    const header = installedHeader(host);
    header.render(120);

    header.invalidate();
    const before = counter.calls();
    assert.deepEqual(header.render(120), expectedHeader(host, 120));
    assert.ok(counter.calls() > before);
  });

  test("looks up commands again on the next session start", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession();
    assert.ok(installedHeader(host).render(120).join("\n").includes("/resources"));

    host.commands = [];
    await host.startSession();
    assert.ok(!installedHeader(host).render(120).join("\n").includes("/resources"));
    assert.equal(host.getCommandsCalls, 2);
  });

  test("sets no header outside the TUI", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession("print");
    assert.equal(host.header, undefined);
    assert.equal(host.getCommandsCalls, 0);
  });
});
