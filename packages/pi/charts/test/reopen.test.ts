import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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
import { getCapabilities, setCapabilities, type TUI } from "@earendil-works/pi-tui";

import type { ChartsApi } from "../src/api.ts";
import charts from "../src/index.ts";
import type { chartParameters } from "../src/spec.ts";

function setup(t: TestContext, cwd = tmpdir()) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const events = createEventBus();
  const settings: { charts?: { inspection: string } } = {};
  const handlers = new Map<string, Set<() => void>>();
  let tool!: ToolDefinition<typeof chartParameters>;
  const commands = new Map<string, RegisteredCommand>();
  charts({
    events,
    getSettings: () => settings,
    registerTool(value: typeof tool) {
      tool = value;
    },
    registerCommand(name: string, value: RegisteredCommand) {
      commands.set(name, value);
    },
    on(name: string, callback: () => void) {
      const listeners = handlers.get(name) ?? new Set();
      handlers.set(name, listeners);
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  } as unknown as ExtensionAPI);
  let api!: ChartsApi;
  events.emit("luxass:charts:v1", (value: ChartsApi) => {
    api = value;
  });
  const notices: string[] = [];
  let filename: string | undefined;
  const shown = t.mock.fn(() => false);
  const ctx = {
    cwd,
    mode: "tui",
    ui: {
      notify: (message: string) => notices.push(message),
      custom: shown,
      input: () => filename,
    },
  } as unknown as ExtensionCommandContext;
  return {
    api,
    ctx,
    notices,
    shown,
    settings,
    draw: (input: Parameters<typeof tool.execute>[1], mode = "tui") =>
      tool.execute("test", input, undefined, undefined, {
        ui: ctx.ui,
        mode,
      } as ExtensionToolContext),
    reopen: (args = "") => commands.get("chart")!.handler(args, ctx),
    pick: () => commands.get("charts")!.handler("", ctx),
    save: async (name?: string, args = "") => {
      filename = name;
      shown.mock.mockImplementationOnce(() => true);
      await commands.get("chart")!.handler(args, ctx);
    },
    emit: (name: string) => handlers.get(name)!.forEach((fn) => fn()),
  };
}

test("/chart retains snapshots only for successful interactive tool calls", async (t) => {
  const { api, ctx, notices, shown, draw, reopen } = setup(t);
  const spec = { marks: [{ type: "bar" as const, y: [3] }] };
  await api.show(ctx, spec);
  await draw(spec, "print");
  await reopen();
  assert.match(notices.pop()!, /chart_render/);
  await draw(spec);
  spec.marks.length = 0;
  await assert.rejects(draw(spec));
  await reopen();
  assert.equal(shown.mock.callCount(), 2);
  assert.deepEqual(notices, []);
  setCapabilities({ ...getCapabilities(), images: null });
  await reopen();
  assert.match(notices.pop()!, /inline images/);
});

test("/chart numbers successful renders newest first without reordering them on export", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-chart-history-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { draw, reopen, save, api, ctx, notices } = setup(t, cwd);
  const spec = { title: "First", marks: [{ type: "bar" as const, y: [3] }] };
  await draw(spec);
  spec.title = "Second";
  await draw(spec);
  await draw(spec, "print");
  await api.show(ctx, spec);
  await api.render(spec);
  await assert.rejects(draw({ marks: [] }));
  for (const [file, args, title] of [
    ["previous.svg", " 2 ", "First"],
    ["latest.svg", "", "Second"],
    ["one.svg", "1", "Second"],
  ] as const) {
    await save(file, args);
    assert.ok((await readFile(join(cwd, file), "utf8")).includes(title));
  }
  await reopen("3");
  assert.match(notices.at(-1)!, /Only 2 charts/);
});

test("arrow keys browse a fixed history and save the visible chart, not the starting one", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-chart-switch-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { ctx, draw, reopen, notices, settings } = setup(t, cwd);
  const drawBar = (title: string, value: number) =>
    draw({
      title,
      marks: [{ type: "bar", y: [value, value + 1] }],
    });
  const first = await drawBar("Oldest", 10);
  await drawBar("Middle", 20);
  await drawBar("Newest", 30);
  Object.assign(ctx.ui, {
    input: () => "shown.png",
    async custom(factory: Parameters<ExtensionCommandContext["ui"]["custom"]>[0]) {
      let save: unknown;
      const view = await factory(
        { terminal: { rows: 35 }, requestRender() {} } as unknown as TUI,
        { fg: (_: string, text: string) => text } as Theme,
        {
          matches: (data: string, key: string) =>
            (data === "\r" && key === "tui.select.confirm") ||
            (data === "\u001b" && key === "tui.select.cancel"),
        } as KeybindingsManager,
        (result) => {
          save = result;
        },
      );
      const lines = () => view.render(82);
      const press = (key: string) => view.handleInput?.(key);
      const middle = lines();
      assert.match(middle.at(-1)!, /Chart 2\/3 · ← older · → newer/);
      if (!settings.charts) {
        assert.equal(middle.at(-1), "Chart 2/3 · ← older · → newer · s save · Esc or q to close");
        press("\r");
        assert.deepEqual(lines(), middle);
        press("\u001b[D");
        assert.match(lines().at(-1)!, /Chart 3\/3/);
        press("\u001b");
        view.dispose?.();
        assert.equal(save, false);
        return save;
      }
      assert.match(middle.at(-1)!, /Enter inspect/);
      press("\r");
      assert.match(lines().at(-3)!, /Chart 2\/3 · Middle/);
      assert.match(lines().at(-2)!, /1\/2  0 · 20/);
      assert.notEqual(lines()[0], middle[0]);
      assert.doesNotMatch(lines().at(-1)!, /older|newer/);
      press("\u001b[C");
      assert.match(lines().at(-2)!, /2\/2  1 · 21/);
      press("\u001b");
      assert.equal(save, undefined);
      assert.deepEqual(lines(), middle);
      await drawBar("Arrived while viewing", 40);
      press("[");
      press("\u001b[1;1:3D"); // Kitty key release
      assert.deepEqual(lines(), middle);
      press("\u001b[C");
      press("\u001b[C");
      assert.match(lines().at(-1)!, /Chart 1\/3/);
      assert.notEqual(lines()[0], middle[0]);
      press("\u001b[D");
      assert.match(lines().at(-1)!, /Chart 2\/3/);
      assert.equal(lines()[0], middle[0]);
      press("\u001b[D");
      press("\u001b[D");
      assert.match(lines().at(-1)!, /Chart 3\/3/);
      press("\r");
      assert.match(lines().at(-2)!, /1\/2  0 · 10/);
      press("s");
      view.dispose?.();
      assert.equal(save, true);
      return save;
    },
  });
  await reopen("2");
  assert.deepEqual(notices, []);
  settings.charts = { inspection: "highlight" };
  await reopen("2");
  assert.match(notices.at(-1)!, /Saved/);
  const block = first.content[0];
  assert.ok(block?.type === "image");
  assert.equal(await readFile(join(cwd, "shown.png"), "base64"), block.data);
});

test("/charts opens the selected snapshot even if a render finishes while choosing", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-chart-picker-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { ctx, draw, pick, shown } = setup(t, cwd);
  const drawBuild = (value: number) =>
    draw({ title: "Build", marks: [{ type: "bar", y: [value] }] });
  const first = await drawBuild(1);
  await drawBuild(2);
  ctx.ui.select = async (title, labels) => {
    assert.equal(title, "Charts");
    assert.deepEqual(labels, ["1  Build", "2  Build"]);
    await drawBuild(3);
    return labels[1];
  };
  ctx.ui.input = async () => "picked.png";
  shown.mock.mockImplementationOnce(() => true);
  await pick();
  const block = first.content[0];
  assert.ok(block?.type === "image");
  assert.equal(await readFile(join(cwd, "picked.png"), "base64"), block.data);
});

test("/charts handles empty history, cancellation and a branch change during selection", async (t) => {
  const { ctx, pick, notices, draw, shown, emit } = setup(t);
  await pick();
  assert.match(notices.pop()!, /chart_render/);
  await draw({ marks: [{ type: "line", y: [1, 2] }] });
  ctx.ui.select = async () => undefined;
  await pick();
  let signal: AbortSignal | undefined;
  ctx.ui.select = async (_, labels, options) => {
    signal = options?.signal;
    emit("session_tree");
    return labels[0];
  };
  await pick();
  assert.ok(signal?.aborted);
  assert.equal(shown.mock.callCount(), 0);
  assert.deepEqual(notices, []);
});

test("invalid history numbers do not open a different chart", async (t) => {
  const { draw, reopen, notices, shown } = setup(t);
  await draw({ marks: [{ type: "bar", y: [1] }] });
  for (const args of ["0", "-1", "1.5", "1e0", "1 2", "last"]) {
    await reopen(args);
    assert.match(notices.pop()!, /Usage: \/chart/);
  }
  await reopen("2");
  assert.match(notices.pop()!, /Only 1 chart/);
  assert.equal(shown.mock.callCount(), 0);
});

test("changing branches and shutdown clear all history, including renders in flight", async (t) => {
  const { emit, draw, reopen, notices, shown } = setup(t);
  for (const event of ["session_tree", "session_shutdown"]) {
    const spec = { marks: [{ type: "bar", y: [1] }] };
    await draw(spec);
    await draw(spec);
    const pending = draw(spec);
    emit(event);
    await pending;
    await reopen();
    assert.match(notices.pop()!, /chart_render/);
  }
  assert.equal(shown.mock.callCount(), 0);
});

test("/chart saves the full original image only to an explicit new PNG or SVG file", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-chart-export-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { draw, save, notices } = setup(t, cwd);
  const result = await draw({
    panels: [
      { title: "Changes", marks: [{ type: "bar", y: [3, 5] }] },
      { title: "Distribution", marks: [{ type: "pie", values: [9, 3], labels: ["X", "Y"] }] },
    ],
  });
  await save();
  await save("bad.txt");
  assert.deepEqual(await readdir(cwd), []);
  const existing = join(cwd, "existing.png");
  await writeFile(existing, "keep");
  await save("existing.png");
  assert.equal(await readFile(existing, "utf8"), "keep");
  assert.match(notices.at(-1)!, /EEXIST/);

  await save("chart.png");
  const png = join(cwd, "chart.png");
  const block = result.content[0];
  assert.ok(block?.type === "image");
  assert.equal(await readFile(png, "base64"), block.data);
  if (process.platform !== "win32") assert.equal((await stat(png)).mode & 0o077, 0);
  const svg = join(cwd, "chart.svg");
  await save(svg);
  const contents = await readFile(svg, "utf8");
  assert.match(contents, /Changes/);
  assert.match(contents, /Distribution/);
});
