import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionToolContext,
  type RegisteredCommand,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";

import type { ChartsApi } from "../src/api.ts";
import charts from "../src/index.ts";
import type { chartParameters } from "../src/spec.ts";

function setup(t: TestContext) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const events = createEventBus();
  const handlers = new Map<string, Set<() => void>>();
  let tool!: ToolDefinition<typeof chartParameters>;
  let command!: RegisteredCommand;
  charts({
    events,
    registerTool(value: typeof tool) {
      tool = value;
    },
    registerCommand(name: string, value: RegisteredCommand) {
      assert.equal(name, "chart");
      command = value;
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
  const shown = t.mock.fn();
  const ctx = {
    mode: "tui",
    ui: { notify: (message: string) => notices.push(message), custom: shown },
  } as unknown as ExtensionCommandContext;
  return {
    api,
    ctx,
    notices,
    shown,
    draw: (input: Parameters<typeof tool.execute>[1], mode = "tui") =>
      tool.execute("test", input, undefined, undefined, {
        ui: ctx.ui,
        mode,
      } as ExtensionToolContext),
    reopen: () => command.handler("", ctx),
    emit: (name: string) => handlers.get(name)!.forEach((fn) => fn()),
  };
}

test("/chart retains only a snapshot of a successful interactive tool call", async (t) => {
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

test("changing branches and shutdown clear the snapshot, including renders in flight", async (t) => {
  const { emit, draw, reopen, notices, shown } = setup(t);
  for (const event of ["session_tree", "session_shutdown"]) {
    const spec = { marks: [{ type: "bar", y: [1] }] };
    await draw(spec);
    const pending = draw(spec);
    emit(event);
    await pending;
    await reopen();
    assert.match(notices.pop()!, /chart_render/);
  }
  assert.equal(shown.mock.callCount(), 0);
});
