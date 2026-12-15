import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionContext,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, type Component, type TUI } from "@earendil-works/pi-tui";

import { registerChartsApi, type ChartsApi } from "../src/api.ts";
import { inspectionPng, inspectionScene } from "../src/inspector-frame.ts";

const spec = { marks: [{ type: "bar" as const, y: [1, 3] }] };

function setup(t: TestContext, interact?: (view: Component, terminal: { rows: number }) => void) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });

  const events = createEventBus();
  const shutdown = new Set<() => void>();
  registerChartsApi({
    events,
    on(name: string, handler: () => void) {
      assert.equal(name, "session_shutdown");
      shutdown.add(handler);
      return () => shutdown.delete(handler);
    },
  } as unknown as ExtensionAPI);
  const replies: ChartsApi[] = [];
  events.emit("luxass:charts:v1", (api: ChartsApi) => replies.push(api));
  const [api] = replies;
  assert.ok(api);
  const theme = {
    appearance: "light",
    colors: {},
    fg: (_key: string, text: string) => text,
  } as unknown as Theme;
  const keys = {
    matches: (data: string, key: string) => data === "cancel" && key === "tui.select.cancel",
  };
  const ctx = {
    mode: "tui",
    ui: {
      theme,
      async custom(factory: Parameters<ExtensionContext["ui"]["custom"]>[0], options?: unknown) {
        assert.equal(options, undefined);
        assert.ok(interact, "Unexpected chart dialog");
        const terminal = { rows: 35 };
        let closed = false;
        const view = await factory(
          { terminal, requestRender() {} } as unknown as TUI,
          theme,
          keys as KeybindingsManager,
          () => {
            closed = true;
          },
        );
        interact(view, terminal);
        assert.ok(closed);
        view.dispose?.();
      },
    },
  } as unknown as ExtensionContext;
  t.after(() => assert.equal(shutdown.size, 0));
  return { api, ctx, shutdown };
}

test("show uses the host theme and resizes one temporary image until cancel or q", async (t) => {
  let prefix = "";
  let key = "cancel";
  const { api, ctx } = setup(t, (view, terminal) => {
    for (const [width, rows] of [
      [120, 35],
      [120, 16],
      [60, 25],
    ] as const) {
      terminal.rows = rows;
      view.invalidate();
      const lines = view.render(width);
      assert.ok(lines.length <= rows);
      assert.ok(lines[0]?.includes("\u001b_G"));
      assert.ok(lines[0]?.includes(prefix));
      assert.match(lines.at(-1)!, /Esc close/);
      assert.doesNotMatch(lines.at(-1)!, /s save/);
    }
    view.handleInput?.(key);
  });
  const scene = inspectionScene(spec, ctx.ui.theme)(0, 0, 0, { label: "0", value: "1" });
  prefix = inspectionPng(scene).slice(0, 256);
  assert.equal(await api.show(ctx, spec), true);
  key = "q";
  assert.equal(await api.show(ctx, spec), true);
});

test("show moves the highlight between bars and keeps the category on series changes", async (t) => {
  const { api, ctx } = setup(t, (view) => {
    const read = () => view.render(116);
    const first = read();
    assert.match(first.at(-2)!, /Reader · 3 seconds/);
    view.handleInput?.("\u001b[C");
    const parser = read();
    assert.match(parser.at(-2)!, /Parser · 5 seconds/);
    assert.notEqual(first[0], parser[0]);
    view.handleInput?.("\u001b[B");
    const current = read();
    assert.match(current.at(-2)!, /Parser · 1 second/);
    assert.notEqual(parser[0], current[0]);
    view.handleInput?.("d");
    assert.ok(!read().join("").includes("\u001b_G"));
    view.handleInput?.("q");
  });
  const shown = await api.show(ctx, {
    x: ["Reader", "Parser"],
    yAxis: { format: "duration" },
    marks: [
      { type: "bar", y: [3, 5] },
      { type: "bar", y: [2, 1] },
    ],
  });
  assert.equal(shown, true);
});

test("show skips rendering outside image terminals and rejects invalid charts in the TUI", async (t) => {
  const { api, ctx } = setup(t);
  const invalid = { ...spec, x: ["only one"] };
  await assert.rejects(api.show(ctx, invalid), /marks\[0\]\.y/);
  assert.equal(await api.show({ ...ctx, mode: "print" }, invalid), false);
  setCapabilities({ ...getCapabilities(), images: null });
  assert.equal(await api.show(ctx, invalid), false);
});

test("show handles session shutdown before the PNG is ready or while the view is open", async (t) => {
  let views = 0;
  const { api, ctx, shutdown } = setup(t, () => {
    views++;
    for (const stop of shutdown) stop();
  });
  const result = api.show(ctx, spec);
  for (const stop of shutdown) stop();
  assert.equal(await result, true);
  assert.equal(views, 0);
  assert.equal(await api.show(ctx, spec), true);
  assert.equal(views, 1);
});

test("caller cancellation closes the viewer and rejects with the signal reason", async (t) => {
  const controller = new AbortController();
  const { api, ctx } = setup(t, () => controller.abort());
  const { signal } = controller;
  await assert.rejects(api.show(ctx, spec, { signal }), { name: "AbortError" });
  await assert.rejects(api.show(ctx, spec, { signal }), { name: "AbortError" });
});
