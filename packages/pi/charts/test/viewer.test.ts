import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionContext,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, type Component, type TUI } from "@earendil-works/pi-tui";
import { expect, it, type TestContext } from "vitest";

import { registerChartsApi, type ChartsApi } from "../src/api.ts";

const spec = { marks: [{ type: "bar" as const, y: [1, 3] }] };

function setup(t: TestContext, interact?: (view: Component, terminal: { rows: number }) => void) {
  const capabilities = getCapabilities();
  t.onTestFinished(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "iterm2" });

  const events = createEventBus();
  const shutdown = new Set<() => void>();
  registerChartsApi({
    events,
    on(name: string, handler: () => void) {
      expect(name).toBe("session_shutdown");
      shutdown.add(handler);
      return () => shutdown.delete(handler);
    },
  } as unknown as ExtensionAPI);
  const replies: ChartsApi[] = [];
  events.emit("luxass:charts:v1", (api: ChartsApi) => replies.push(api));
  const [api] = replies;
  if (!api) expect.fail("Missing api");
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
        expect(options).toBeUndefined();
        if (!interact) expect.fail("Unexpected chart dialog");
        const terminal = { rows: 35 };
        let closed = false;
        const view = await factory(
          { terminal } as TUI,
          theme,
          keys as KeybindingsManager,
          (save) => {
            expect(save, "extension dashboards cannot request an export").not.toBe(true);
            closed = true;
          },
        );
        interact(view, terminal);
        if (!closed) expect.fail("Missing closed");
        view.dispose?.();
      },
    },
  } as unknown as ExtensionContext;
  t.onTestFinished(() => expect(shutdown.size).toBe(0));
  return { api, ctx, shutdown };
}

it("show uses the host theme and resizes one temporary image until cancel or q", async (t) => {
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
      expect(lines.length).toBeLessThanOrEqual(rows);
      const pictures = lines.filter((line) => line.includes("1337;File="));
      expect(pictures).toHaveLength(1);
      expect(pictures[0]!.includes(png), "The complete themed PNG should survive resize").toBe(
        true,
      );
      expect(lines.at(-1)!).toMatch(/Esc or q/);
    }
    expect(view.render(90).at(-1)!).not.toMatch(/s save|older|newer/);
    view.handleInput?.("\u001b[D");
    view.handleInput?.("\u001b[C");
    view.handleInput?.("s");
    view.handleInput?.(key);
  });
  const png = (await api.render(spec, { theme: ctx.ui.theme })).data;
  expect(await api.show(ctx, spec)).toBe(true);
  key = "q";
  expect(await api.show(ctx, spec)).toBe(true);
});

it("show skips rendering outside image terminals and rejects invalid charts in the TUI", async (t) => {
  const { api, ctx } = setup(t);
  const invalid = { ...spec, x: ["only one"] };
  await expect(api.show(ctx, invalid)).rejects.toThrow(/marks\[0\]\.y/);
  expect(await api.show({ ...ctx, mode: "print" }, invalid)).toBe(false);
  setCapabilities({ ...getCapabilities(), images: null });
  expect(await api.show(ctx, invalid)).toBe(false);
});

it("show handles session shutdown before the PNG is ready or while the view is open", async (t) => {
  let views = 0;
  const { api, ctx, shutdown } = setup(t, () => {
    views++;
    for (const stop of shutdown) stop();
  });
  const result = api.show(ctx, spec);
  for (const stop of shutdown) stop();
  expect(await result).toBe(true);
  expect(views).toBe(0);
  expect(await api.show(ctx, spec)).toBe(true);
  expect(views).toBe(1);
});

it("caller cancellation closes the viewer and rejects with the signal reason", async (t) => {
  const controller = new AbortController();
  const reason = new Error("Caller closed the report");
  const { api, ctx } = setup(t, () => controller.abort(reason));
  const { signal } = controller;
  await expect(api.show(ctx, spec, { signal })).rejects.toBe(reason);
  await expect(api.show(ctx, spec, { signal })).rejects.toBe(reason);
});
