import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import charts from "../src/index.ts";
import type { chartParameters } from "../src/spec.ts";

function register() {
  const tools: ToolDefinition<typeof chartParameters>[] = [];
  charts({
    registerTool: (tool: ToolDefinition<typeof chartParameters>) => tools.push(tool),
  } as unknown as ExtensionAPI);
  assert.equal(tools.length, 1);
  return tools[0]!;
}

const ctx = { mode: "print" } as ExtensionToolContext;
const input = { title: "Commits", x: ["Monday", "Tuesday"], marks: [{ type: "bar", y: [3, 5] }] };

test("one codemode tool returns a direct PNG image, not a wrapper or paths", async () => {
  const tool = register();
  assert.equal(tool.namespace?.name, "charts");
  assert.equal(tool.name, "chart_render");
  assert.equal(tool.exposure, "codemode");
  const result = await tool.execute("test", input, undefined, undefined, ctx);
  assert.ok(Value.Check(tool.outputSchema!, result.structuredContent));
  const [block] = result.content;
  assert.ok(block?.type === "image");
  assert.deepEqual(result.structuredContent, block);
  assert.equal(block.mimeType, "image/png");
  assert.equal(
    Buffer.from(block.data, "base64").subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
  );
});

test("invalid requests throw, with all offending paths in one error", async () => {
  const tool = register();
  const bad = {
    panels: [
      { x: [1, 2], marks: [{ type: "line", y: [1], lineWidth: 4 }] },
      { marks: [{ type: "bar", y: ["23", 12], stack: true }] },
    ],
  };
  await assert.rejects(tool.execute("test", bad, undefined, undefined, ctx), (error: Error) => {
    for (const path of [
      "panels[0].marks[0].lineWidth",
      "panels[0].marks[0].y",
      "panels[1].marks[0].stack",
      "panels[1].marks[0].y[0]",
    ]) {
      assert.ok(error.message.includes(path), error.message);
    }
    assert.match(error.message, /Number\(\)/);
    return true;
  });
});

test("aborted calls do not render", async () => {
  await assert.rejects(register().execute("test", input, AbortSignal.abort(), undefined, ctx), {
    name: "AbortError",
  });
});
