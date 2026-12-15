import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionToolContext,
  type KeybindingsManager,
  type RegisteredCommand,
  type Theme,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  KeybindingsManager as Keys,
  setCapabilities,
  type TUI,
  TUI_KEYBINDINGS,
} from "@earendil-works/pi-tui";

import charts from "../src/index.ts";
import { layoutChart } from "../src/render.ts";
import { type chartParameters, parseChart } from "../src/spec.ts";

function dashboard() {
  return {
    panels: [
      {
        title: "Changes",
        x: ["A", "B", "C"],
        marks: [
          { type: "line", y: [1, null, 2] },
          { type: "point", y: [5, 6, 7] },
        ],
      },
      { title: "Distribution", marks: [{ type: "pie", values: [9, 3], labels: ["X", "Y"] }] },
    ],
  };
}

function setup(t: TestContext, cwd = tmpdir()) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const commands = new Map<string, RegisteredCommand>();
  const handlers = new Map<string, () => void>();
  let tool!: ToolDefinition<typeof chartParameters>;
  charts({
    events: createEventBus(),
    registerTool: (value: typeof tool) => {
      tool = value;
    },
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    on: (name: string, callback: () => void) => handlers.set(name, callback),
  } as unknown as ExtensionAPI);
  const theme = {
    appearance: "light",
    colors: {},
    fg: (_: string, text: string) => text,
  } as unknown as Theme;
  const keys = new Keys(TUI_KEYBINDINGS) as KeybindingsManager;
  const tui = { terminal: { rows: 36 }, requestRender() {} } as unknown as TUI;
  const notices: string[] = [];
  return {
    handlers,
    notices,
    theme,
    draw: (input: Parameters<typeof tool.execute>[1], mode = "tui") =>
      tool.execute("test", input, undefined, undefined, {
        mode,
        ui: { theme },
      } as ExtensionToolContext),
    inspect: async (input: string[], filename?: string) => {
      const frames: string[] = [];
      const ctx = {
        cwd,
        mode: "tui",
        ui: {
          theme,
          notify: (message: string) => notices.push(message),
          input: () => filename,
          async custom(factory: Parameters<ExtensionCommandContext["ui"]["custom"]>[0]) {
            let result: unknown;
            const view = await factory(tui, theme, keys, (value) => {
              result = value;
            });
            for (const key of input) {
              frames.push(view.render(110).join("\n"));
              if (key === "shutdown") handlers.get("session_shutdown")!();
              else view.handleInput?.(key);
            }
            view.dispose?.();
            if (result === undefined) throw new Error("Inspector did not close");
            return result;
          },
        },
      } as unknown as ExtensionCommandContext;
      await commands.get("chart")!.handler("", ctx);
      return frames;
    },
  };
}

test("the inspector navigates a snapshot of the last successful interactive chart", async (t) => {
  const { draw, inspect, notices } = setup(t);
  const spec = dashboard();
  await draw(spec);
  spec.panels[0]!.title = "Mutated";
  await assert.rejects(draw({ marks: [] }));
  await draw({ marks: [{ type: "bar", y: [1] }] }, "print");
  const frames = await inspect(["\u001b[C", "\u001b[B", "\t", "\r", "d", "q"]);
  assert.deepEqual(notices, []);
  assert.match(frames[0]!, /Changes/);
  assert.match(frames[1]!, /B · No data/);
  assert.match(frames[2]!, /B · 6/);
  assert.doesNotMatch(frames[2]!, /"x":|"y":/);
  assert.notEqual(frames[0]!.split("\n")[0], frames[1]!.split("\n")[0]);
  assert.notEqual(frames[1]!.split("\n")[0], frames[2]!.split("\n")[0]);
  assert.match(frames[3]!, /Panel 2\/2/);
  assert.match(frames[4]!, /expanded/);
  assert.ok(frames[4]!.includes("\u001b_G"));
  assert.ok(!frames[5]!.includes("\u001b_G"));
  assert.match(frames[5]!, /Y · 3 \(25%\)/);
});

test("data-only inspection escapes labels, preserves heatmap coordinates and clears on navigation", async (t) => {
  const { draw, inspect, handlers, notices } = setup(t);
  setCapabilities({ ...getCapabilities(), images: null });
  await draw({
    marks: [
      {
        type: "heatmap",
        x: ["A", "B"],
        y: ["top", "bottom"],
        values: [
          [1, 2],
          [3, 4],
        ],
      },
    ],
  });
  const [rows] = await inspect(["\u001b"]);
  assert.match(rows!, /B · bottom · 4/);
  await draw({ marks: [{ type: "bar", x: ["line\n\u001b[31m"], y: [4] }] });
  const [escaped] = await inspect(["shutdown"]);
  assert.ok(!escaped!.includes("\u001b[31m"));
  assert.deepEqual(notices, []);
  assert.deepEqual(await inspect(["q"]), []);
  assert.match(notices.at(-1)!, /chart_render/);
  const pending = draw(dashboard());
  handlers.get("session_tree")!();
  await pending;
  assert.deepEqual(await inspect(["q"]), []);
});

test("switching series follows x even when the new series has different samples", async (t) => {
  const { draw, inspect } = setup(t);
  await draw({
    marks: [
      { type: "line", x: [1, 3, 5], y: [3, 5, 6] },
      { type: "point", x: [3, 4], y: [9, 8] },
    ],
  });
  const frames = await inspect(["\u001b[C", "\u001b[B", "\u001b[A", "q"]);
  assert.match(frames[1]!, /2\/3  3 · 5/);
  assert.match(frames[2]!, /1\/2  3 · 9/);
  assert.match(frames[3]!, /2\/3  3 · 5/);
});

test("the tooltip rounds reported costs, but the table retains each original value", async (t) => {
  const { draw, inspect } = setup(t);
  await draw({
    x: ["build"],
    yAxis: { format: "currency" },
    marks: [{ type: "bar", y: [0.44881400000000005] }],
  });
  const frames = await inspect(["d", "d", "q"]);
  assert.match(frames[0]!, /build · \$0\.448814\n/);
  assert.match(frames[1]!, /build · 0\.44881400000000005\n/);
  assert.equal(frames[2]!, frames[0]!);
});

test("save requires an explicit new PNG or SVG and respects panel expansion", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-chart-save-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { draw, inspect, notices, theme } = setup(t, cwd);
  const spec = dashboard();
  await draw(spec);
  await inspect(["s"]);
  await inspect(["s"], "bad.txt");
  assert.deepEqual(await readdir(cwd), []);
  await writeFile(join(cwd, "existing.png"), "keep");
  await inspect(["s"], "existing.png");
  assert.equal(await readFile(join(cwd, "existing.png"), "utf8"), "keep");
  assert.match(notices.at(-1)!, /EEXIST/);
  await inspect(["\u001b[C", "\u001b[B", "s"], "dashboard.png");
  assert.deepEqual(
    await readFile(join(cwd, "dashboard.png")),
    Buffer.from(layoutChart(parseChart(spec), theme).toPNGSync({ scale: 1.5 })),
  );
  await inspect(["\t", "\r", "s"], "panel.svg");
  const svg = await readFile(join(cwd, "panel.svg"), "utf8");
  assert.match(svg, /Distribution/);
  assert.doesNotMatch(svg, /Changes/);
});
