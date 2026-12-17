import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  RegisteredCommand,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { type Component, KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";

import piInsights from "../src/index.ts";

test("the three shortcuts open one dashboard and tabbing past Compare never opens a picker", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "insights-ui-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  t.after(async () => {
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
        assert.ok(choice);
        return choice;
      },
    },
  } as unknown as ExtensionCommandContext;
  inputs.push("\t", "q");
  await commands.get("trace")!.handler("", ctx);
  assert.match(screens.shift()!, /\[Trace\]/);
  assert.match(screens.shift()!, /\[Compare\]/);
  assert.equal(scans, 0);
  assert.equal(comparisons, 0);
  await commands.get("compare")!.handler("", ctx);
  assert.match(screens.shift()!, /\[Compare\]/);
  assert.equal(comparisons, 1);
  inputs.push("\t", "\t", "\t", "q");
  await commands.get("insights")!.handler("", ctx);
  for (const name of ["Overview", "Projects", "Models", "Trace"])
    assert.ok(screens.shift()!.includes("[" + name + "]"));
  assert.equal(scans, 1);
});
