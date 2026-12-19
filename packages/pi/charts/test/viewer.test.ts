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

const spec = { marks: [{ type: "bar" as const, y: [1, 3] }] };

function setup(t: TestContext, interact?: (view: Component, terminal: { rows: number }) => void) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });

  const events = createEventBus();
  const settings: { charts?: unknown } = {};
  const shutdown = new Set<() => void>();
  registerChartsApi({
    events,
    getSettings: () => settings,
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
    matches: (data: string, key: string) =>
      (data === "cancel" && key === "tui.select.cancel") ||
      (data === "confirm" && key === "tui.select.confirm"),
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
          (save) => {
            assert.notEqual(save, true, "extension dashboards cannot request an export");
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
  return { api, ctx, shutdown, settings };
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
      assert.equal(lines.at(-1), "Esc or q to close");
    }
    assert.doesNotMatch(view.render(90).at(-1)!, /s save|older|newer/);
    view.handleInput?.("\u001b[D");
    view.handleInput?.("\u001b[C");
    view.handleInput?.("s");
    view.handleInput?.(key);
  });
  prefix = (await api.render(spec, { theme: ctx.ui.theme })).data.slice(0, 256);
  assert.equal(await api.show(ctx, spec), true);
  key = "q";
  assert.equal(await api.show(ctx, spec), true);
});

test("missing, off and invalid inspection settings leave Enter inactive", async (t) => {
  const { api, ctx, settings } = setup(t, (view) => {
    const original = view.render(90);
    assert.doesNotMatch(original.at(-1)!, /inspect/);
    view.handleInput?.("confirm");
    assert.deepEqual(view.render(90), original);
    view.handleInput?.("cancel");
  });
  for (const charts of [
    undefined,
    null,
    true,
    {},
    { inspection: "off" },
    { inspection: "typo" },
    { inspection: true },
  ]) {
    settings.charts = charts;
    assert.equal(await api.show(ctx, spec), true);
  }
});

test("show inspects observations, series and dashboard panels only after confirmation", async (t) => {
  const { api, ctx, settings } = setup(t, (view) => {
    const lines = () => view.render(90);
    const value = () => lines().at(-2);
    const original = lines();
    assert.match(original.at(-1)!, /Enter inspect/);
    view.handleInput?.("\u001b[C");
    assert.deepEqual(lines(), original);
    view.handleInput?.("confirm");
    assert.match(lines().at(-1)!, /Esc back/);
    assert.doesNotMatch(lines().at(-1)!, /s save|older|newer/);
    view.handleInput?.("s");
    assert.equal(value(), "1/2  Reader · 3 seconds");
    view.handleInput?.("\u001b[C");
    assert.equal(value(), "2/2  Parser · 5 seconds");
    assert.equal(lines()[0], original[0]);
    view.handleInput?.("\u001b[B");
    assert.equal(value(), "2/2  Parser · 1 second");
    view.handleInput?.("\t");
    assert.equal(value(), "1/2  X · 9");
    view.handleInput?.("\u001b[Z");
    assert.equal(value(), "2/2  Parser · 5 seconds");
    view.handleInput?.("cancel");
    assert.deepEqual(lines(), original);
    view.handleInput?.("confirm");
    assert.equal(value(), "1/2  Reader · 3 seconds");
    view.handleInput?.("q");
  });
  settings.charts = { inspection: "values" };
  assert.equal(
    await api.show(ctx, {
      panels: [
        {
          x: ["Reader", "Parser"],
          yAxis: { format: "duration" },
          marks: [
            { type: "bar", y: [3, 5] },
            { type: "bar", y: [2, 1] },
          ],
        },
        { marks: [{ type: "pie", labels: ["X", "Y"], values: [9, 3] }] },
      ],
    }),
    true,
  );
});

test("only highlight mode changes the image and only during inspection", async (t) => {
  let mode = "highlight";
  const { api, ctx, settings } = setup(t, (view) => {
    const lines = () => view.render(90);
    const original = lines();
    view.handleInput?.("confirm");
    assert.match(lines().at(-2)!, /1\/2  0 · 1/);
    const first = lines()[0];
    assert.equal(first !== original[0], mode === "highlight");
    view.handleInput?.("\u001b[C");
    assert.match(lines().at(-2)!, /2\/2  1 · 3/);
    assert.equal(lines()[0] !== first, mode === "highlight");
    view.handleInput?.("cancel");
    assert.deepEqual(lines(), original);
    view.handleInput?.("cancel");
  });
  settings.charts = { inspection: mode };
  assert.equal(await api.show(ctx, spec), true);
  mode = "values";
  settings.charts = { inspection: mode };
  assert.equal(await api.show(ctx, spec), true);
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
