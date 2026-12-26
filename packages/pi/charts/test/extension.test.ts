import {
  createEventBus,
  type EventBus,
  type ExtensionAPI,
  type ExtensionToolContext,
  type Theme,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { expect, it, vi } from "vitest";

import type { ChartsApi } from "../src/api.ts";
import charts from "../src/index.ts";
import type { chartParameters } from "../src/spec.ts";
import { Figure } from "../src/vendor/mpl/index.js";

function register(events: EventBus = createEventBus()) {
  const tools: ToolDefinition<typeof chartParameters>[] = [];
  charts({
    events,
    on: () => () => {},
    registerCommand() {},
    registerTool: (tool: ToolDefinition<typeof chartParameters>) => tools.push(tool),
  } as unknown as ExtensionAPI);
  return tools;
}

const ctx = { mode: "print" } as ExtensionToolContext;
const input = {
  title: "Commits",
  x: ["Monday", "Tuesday"],
  marks: [{ type: "bar" as const, y: [3, 5] }],
};

function discover(events: EventBus) {
  const replies: ChartsApi[] = [];
  events.emit("luxass:charts:v1", (api: ChartsApi) => replies.push(api));
  return replies;
}

it("extension and codemode render identical dashboards with the caller's theme", async () => {
  const events = createEventBus();
  const tool = register(events)[0]!;
  const replies = discover(events);
  expect(replies).toHaveLength(1);
  const api = replies[0]!;
  const theme = { appearance: "light", colors: {} } as Theme;
  const tui = { mode: "tui", ui: { theme } } as ExtensionToolContext;
  const spec = { panels: [input], metrics: [{ label: "Total", value: 8 }] };
  const rendered = await api.render(spec, { theme });
  const result = await tool.execute("test", spec, undefined, undefined, tui);
  expect(rendered).toStrictEqual(result.structuredContent);
  expect((await api.render(spec)).data).not.toBe(rendered.data);
});

it("extension callers receive validation and cancellation errors directly", async () => {
  const events = createEventBus();
  register(events);
  const [api] = discover(events);
  if (!api) expect.fail("Missing api");
  await expect(api.render({ ...input, x: ["Monday"] })).rejects.toThrow(/marks\[0\]\.y/);
  await expect(api.render(input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("one codemode tool returns a direct PNG image, not a wrapper or paths", async () => {
  const tools = register();
  expect(tools).toHaveLength(1);
  const tool = tools[0]!;
  expect(tool.namespace?.name).toBe("charts");
  expect(tool.name).toBe("chart_render");
  expect(tool.exposure).toBe("codemode");
  const result = await tool.execute("test", input, undefined, undefined, ctx);
  expect(Value.Check(tool.outputSchema!, result.structuredContent)).toBeTruthy();
  const [block] = result.content;
  if (block?.type !== "image") expect.fail("Expected image content");
  expect(result.structuredContent).toStrictEqual(block);
  expect(block.mimeType).toBe("image/png");
  expect(Buffer.from(block.data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
});

it("invalid requests throw, with all offending paths in one error", async () => {
  const tool = register()[0]!;
  const bad = {
    panels: [
      { x: [1, 2], marks: [{ type: "line", y: [1], lineWidth: 4 }] },
      { marks: [{ type: "bar", y: ["23", 12], stack: true }] },
    ],
  };
  const result = tool.execute("test", bad, undefined, undefined, ctx);
  for (const path of [
    "panels[0].marks[0].lineWidth",
    "panels[0].marks[0].y",
    "panels[1].marks[0].stack",
    "panels[1].marks[0].y[0]",
  ]) {
    await expect(result).rejects.toThrow(`${path}:`);
  }
  await expect(result).rejects.toThrow(/Number\(\)/);
});

it("aborting a pending chart_render call stops rasterization", async (t) => {
  const rasterize = vi.spyOn(Figure.prototype, "toPNGSync");
  t.onTestFinished(() => {
    rasterize.mockRestore();
  });
  const controller = new AbortController();
  const pending = register()[0]!.execute("test", input, controller.signal, undefined, ctx);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(rasterize).not.toHaveBeenCalled();
});
