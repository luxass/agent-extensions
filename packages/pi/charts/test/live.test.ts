import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, getCapabilities, setCapabilities, type TUI } from "@earendil-works/pi-tui";

import { openChart } from "../src/viewer.ts";

function chart(n: number) {
  return { title: String(n), marks: [{ type: "bar" as const, y: [n] }] };
}

function png(n: number) {
  return {
    type: "image" as const,
    mimeType: "image/png" as const,
    data: Buffer.from(`frame-${n}`).toString("base64"),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function host(t: TestContext) {
  const capabilities = getCapabilities();
  setCapabilities({ ...capabilities, images: "kitty" });
  t.after(() => setCapabilities(capabilities));
  let shutdown: (() => void) | undefined;
  let frames = 0;
  let dialogs = 0;
  let view: Component;
  const pi = {
    on(name: string, handler: () => void) {
      assert.equal(name, "session_shutdown");
      shutdown = handler;
      return () => {
        shutdown = undefined;
      };
    },
  } as unknown as ExtensionAPI;
  const ctx = {
    mode: "tui",
    ui: {
      async custom(factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) {
        dialogs++;
        const tui = { terminal: { rows: 36 }, requestRender: () => frames++ };
        const theme = { fg: (_key: string, text: string) => text };
        const finished = deferred<void>();
        const component = await factory(tui as unknown as TUI, theme as Theme, {} as never, () =>
          finished.resolve(),
        );
        view = component;
        await finished.promise;
        component.dispose?.();
      },
    },
  } as unknown as ExtensionContext;
  t.after(() => {
    assert.equal(shutdown, undefined);
    assert.equal(dialogs, 1);
  });
  return {
    pi,
    ctx,
    shutdown: () => shutdown!(),
    frames: () => frames,
    read: () => view.render(90).join(""),
  };
}

test("open coalesces bursts, keeps the previous image on failure and closes idempotently", async (t) => {
  const { pi, ctx, frames, read } = host(t);
  const rendered: string[] = [];
  const dashboard = await openChart(pi, ctx, chart(1), async (spec) => {
    rendered.push(spec.title!);
    if (spec.title === "4") throw new Error("invalid chart");
    return png(Number(spec.title));
  });
  assert.ok(dashboard);
  assert.ok(read().includes(png(1).data));
  assert.deepEqual(await Promise.all([dashboard.update(chart(2)), dashboard.update(chart(3))]), [
    false,
    true,
  ]);
  assert.deepEqual(rendered, ["1", "3"]);
  assert.ok(read().includes(png(3).data));
  await assert.rejects(dashboard.update(chart(4)), /invalid chart/);
  assert.ok(read().includes(png(3).data));
  assert.equal(await dashboard.update(chart(5)), true);
  const pending = dashboard.update(chart(6));
  dashboard.close();
  dashboard.close();
  await dashboard.closed;
  assert.equal(await pending, false);
  assert.equal(await dashboard.update(chart(7)), false);
  assert.equal(frames(), 2);
  assert.deepEqual(rendered, ["1", "3", "4", "5"]);
});

test("an older render cannot overwrite a newer frame or reopen a closed view", async (t) => {
  const { pi, ctx, shutdown, frames, read } = host(t);
  const started = deferred<void>();
  const delayed = deferred<ReturnType<typeof png>>();
  const dashboard = await openChart(pi, ctx, chart(1), async (spec) => {
    if (spec.title === "2") {
      started.resolve();
      return delayed.promise;
    }
    return png(Number(spec.title));
  });
  assert.ok(dashboard);
  const pending = dashboard.update(chart(2));
  await started.promise;
  assert.equal(await dashboard.update(chart(3)), true);
  delayed.resolve(png(2));
  assert.equal(await pending, false);
  assert.ok(read().includes(png(3).data));
  shutdown();
  await dashboard.closed;
  assert.equal(await dashboard.update(chart(4)), false);
  assert.equal(frames(), 1);
});
