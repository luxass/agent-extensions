import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { type Component, KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";

import piInsights from "../src/index.ts";

it("the three shortcuts open one dashboard and tabbing past Compare never opens a picker", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "insights-ui-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  t.onTestFinished(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const commands = new Map<string, RegisteredCommand>();
  piInsights({
    registerCommand(name: string, command: RegisteredCommand) {
      commands.set(name, command);
    },
    on() {
      return () => {};
    },
  } as unknown as ExtensionAPI);
  const keys = new KeybindingsManager(TUI_KEYBINDINGS);
  const theme = {
    bold: (s: string) => "[" + s + "]",
    fg: (_color: string, s: string) => s,
  } as Theme;
  const inputs: string[] = [];
  const screens: string[] = [];
  let scans = 0;
  let comparisons = 0;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: directory,
    sessionManager: {
      getSessionId: () => "test",
      getHeader: () => null,
      getEntries: () => {
        scans++;
        return [];
      },
      getSessionFile: () => undefined,
      getSessionDir: () => {
        comparisons++;
        return directory;
      },
      getBranch: () => [],
    },
    ui: {
      custom(
        factory: (
          tui: unknown,
          theme: Theme,
          keys: KeybindingsManager,
          done: (choice: string) => void,
        ) => Component & { dispose?: () => void },
      ) {
        let choice: string | undefined;
        const component = factory(
          { terminal: { rows: 36 }, requestRender() {} },
          theme,
          keys,
          (value) => {
            choice = value;
          },
        );
        screens.push(component.render(108)[0]!);
        component.handleInput?.(inputs.shift() ?? "q");
        component.dispose?.();
        if (!choice) expect.fail("Missing choice");
        return choice;
      },
    },
  } as unknown as ExtensionCommandContext;
  inputs.push("\t", "q");
  await commands.get("trace")!.handler("", ctx);
  expect(screens.shift()!).toMatch(/\[Trace\]/);
  expect(screens.shift()!).toMatch(/\[Compare\]/);
  expect(scans).toBe(0);
  expect(comparisons).toBe(0);
  await commands.get("compare")!.handler("", ctx);
  expect(screens.shift()!).toMatch(/\[Compare\]/);
  expect(comparisons).toBe(1);
  inputs.push("\t", "\t", "\t", "q");
  await commands.get("insights")!.handler("", ctx);
  for (const name of ["Overview", "Projects", "Models", "Trace"])
    expect(screens.shift()!).toContain("[" + name + "]");
  expect(scans).toBe(1);
});
