import { stripVTControlCharacters } from "node:util";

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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import customHeader, { HEADER_COMMANDS, renderHeader } from "../src/custom-header.ts";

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
    getColorMode: () => "truecolor",
    getThinkingBorderColor: (level: string) => (text: string) => {
      calls += 1;
      return sgr(`38;5;${colorCode(`thinking-${level}`)}`, "39", text);
    },
  };
  return { theme: theme as unknown as Theme, calls: () => calls };
}

/** Pi's key bindings, reduced to the ones the header shows. */
function keybindings(thinkingKey: KeyId): KeybindingsManager {
  return new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.interrupt": { defaultKeys: "escape", description: "Interrupt" },
    "app.thinking.cycle": { defaultKeys: thinkingKey, description: "Cycle thinking level" },
  });
}

/** Removes escape codes, so assertions can read the header as plain text. */
function plain(lines: readonly string[]): string {
  return stripVTControlCharacters(lines.join("\n"));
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
    commands: ["resources", "btw", "help"].map(
      (name) => ({ name, source: "extension" }) as SlashCommandInfo,
    ),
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
    interruptKey: "escape",
    thinkingKey,
    commands: HEADER_COMMANDS.filter((entry) =>
      host.commands.some((command) => command.name === entry.name),
    ),
    showLogo: true,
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
  it("renders what renderHeader returns", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession();
    const header = installedHeader(host);

    for (const width of [200, 88, 63, 43, 23, 10]) {
      expect(header.render(width), `width ${width}`).toStrictEqual(expectedHeader(host, width));
    }
  });

  it("repeated renders style nothing and look up commands once a session", async () => {
    const counter = countingTheme();
    const host = createHost(counter.theme);
    await host.startSession();
    const header = installedHeader(host);

    const first = header.render(120);
    const callsForFirstRender = counter.calls();
    expect(callsForFirstRender, `first render made ${callsForFirstRender} calls`).toBeGreaterThan(
      10,
    );
    for (let frame = 0; frame < 50; frame++) {
      expect(header.render(120)).toStrictEqual(first);
    }

    expect(counter.calls()).toBe(callsForFirstRender);
    expect(host.getCommandsCalls).toBe(1);
  });

  it("rebuilds when the width, model, thinking level, or key binding changes", async () => {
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
      expect(header.render(width), name).toStrictEqual(expectedHeader(host, width, thinkingKey));
      expect(counter.calls(), `${name} did not rebuild the header`).toBeGreaterThan(before);
    }
  });

  it("invalidate() rebuilds the header, as a theme change does", async () => {
    const counter = countingTheme();
    const host = createHost(counter.theme);
    await host.startSession();
    const header = installedHeader(host);
    header.render(120);

    header.invalidate();
    const before = counter.calls();
    expect(header.render(120)).toStrictEqual(expectedHeader(host, 120));
    expect(counter.calls()).toBeGreaterThan(before);
  });

  it("looks up commands again on the next session start", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession();
    expect(installedHeader(host).render(120).join("\n")).toContain("/resources");

    host.commands = [];
    await host.startSession();
    expect(installedHeader(host).render(120).join("\n").includes("/resources")).toBeFalsy();
    expect(host.getCommandsCalls).toBe(2);
  });

  it("shows the session and the available commands beside the key hints", async () => {
    const host = createHost(countingTheme().theme);
    host.commands = ["find", "resources", "help"].map(
      (name) => ({ name, source: "extension" }) as SlashCommandInfo,
    );
    await host.startSession();
    const lines = installedHeader(host)
      .render(200)
      .map((line) => plain([line]));

    expect(lines.some((line) => line.includes("Pi v"))).toBeTruthy();
    expect(lines.some((line) => line.includes("agent-extensions"))).toBeTruthy();
    expect(lines.some((line) => line.includes("crow/gpt-6.2-sol  ·  thinking high"))).toBeTruthy();
    expect(
      lines.some((line) => /\/resources {2}loaded resources {5}escape {5}interrupt/.test(line)),
    ).toBeTruthy();
    expect(
      lines.some((line) => /\/find {7}search sessions {6}shift\+tab {2}thinking/.test(line)),
    ).toBeTruthy();
    expect(lines.some((line) => line.includes("/btw") || line.includes("/help"))).toBeFalsy();
    // Every row of the card has the same width.
    const cardRows = lines.filter((line) => line.length > 0);
    expect(new Set(cardRows.map((line) => line.length)).size).toBe(1);
  });

  it("stacks the columns without a frame in a narrow pane", () => {
    const lines = renderHeader({
      theme: countingTheme().theme,
      width: 36,
      project: "agent-extensions",
      model: crowModel,
      thinking: "high",
      interruptKey: "escape",
      thinkingKey: "shift+tab",
      commands: HEADER_COMMANDS,
      showLogo: true,
    });
    const text = plain(lines);

    for (const { name } of HEADER_COMMANDS) {
      expect(text, `/${name} is missing`).toContain(`/${name}`);
    }
    expect(text).toMatch(/shift\+tab/);
    expect(text).not.toMatch(/[╭│╰]/);
    for (const line of lines) {
      expect(plain([line]).includes("…"), `truncated: ${plain([line])}`).toBeFalsy();
    }
  });

  it("sets no header outside the TUI", async () => {
    const host = createHost(countingTheme().theme);
    await host.startSession("print");
    expect(host.header).toBeUndefined();
    expect(host.getCommandsCalls).toBe(0);
  });
});
