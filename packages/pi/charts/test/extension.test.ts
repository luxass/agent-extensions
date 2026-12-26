import {
  createEventBus,
  type EventBus,
  type ExtensionAPI,
  type ExtensionToolContext,
  type Theme,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { expect, it } from "vitest";

import type { ChartsApi } from "../src/api.ts";
import charts from "../src/index.ts";
import type { chartParameters } from "../src/spec.ts";

function register(events: EventBus = createEventBus()) {
  const tools: ToolDefinition<typeof chartParameters>[] = [];
  charts({
    events,
    on: () => () => {},
    registerCommand() {},
    registerTool: (tool: ToolDefinition<typeof chartParameters>) => tools.push(tool),
  } as unknown as ExtensionAPI);
  expect(tools).toHaveLength(1);
  return tools[0]!;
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

it("extensions discover one renderer on demand, including after reload", () => {
  const events = createEventBus();
  expect(discover(events)).toStrictEqual([]);
  register(events);
  expect(discover(events)).toHaveLength(1);
  expect(discover(createEventBus())).toHaveLength(0);
  events.clear();
  expect(discover(events)).toStrictEqual([]);
  register(events);
  expect(discover(events)).toHaveLength(1);
});

it("extension and codemode render identical dashboards with the caller's theme", async () => {
  const events = createEventBus();
  const tool = register(events);
  const [api] = discover(events);
  if (!api) expect.fail("Missing api");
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
  const tool = register();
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
  const tool = register();
  const bad = {
    panels: [
      { x: [1, 2], marks: [{ type: "line", y: [1], lineWidth: 4 }] },
      { marks: [{ type: "bar", y: ["23", 12], stack: true }] },
    ],
  };
  await expect(tool.execute("test", bad, undefined, undefined, ctx)).rejects.toSatisfy(
    (error: Error) => {
      for (const path of [
        "panels[0].marks[0].lineWidth",
        "panels[0].marks[0].y",
        "panels[1].marks[0].stack",
        "panels[1].marks[0].y[0]",
      ]) {
        expect(error.message, error.message).toContain(path);
      }
      expect(error.message).toMatch(/Number\(\)/);
      return true;
    },
  );
});

it("aborted calls do not render", async () => {
  await expect(
    register().execute("test", input, AbortSignal.abort(), undefined, ctx),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
});
