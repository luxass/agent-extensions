import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type RegisteredCommand,
} from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";

import sessionChart from "../examples/session-chart.ts";
import charts from "../src/index.ts";

test("the example discovers Charts at command time and falls back without it or images", async (t) => {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });

  const events = createEventBus();
  const commands = new Map<string, RegisteredCommand>();
  const pi = {
    events,
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    registerTool() {},
    on: () => () => {},
  } as unknown as ExtensionAPI;
  sessionChart(pi);
  const command = commands.get("session-chart");
  assert.ok(command);

  const summaries: string[] = [];
  let chartsShown = 0;
  const branch = [
    { type: "message", message: { role: "user", content: "Hi" } },
    {
      type: "message",
      message: { role: "assistant", usage: { output: 13 }, content: [{ type: "toolCall" }] },
    },
    {
      type: "message",
      message: { role: "assistant", usage: { output: 25 }, content: [{ type: "text" }] },
    },
  ];
  const ctx = {
    mode: "tui",
    sessionManager: { getBranch: () => branch },
    ui: {
      notify: (message: string) => summaries.push(message),
      async custom() {
        chartsShown++;
      },
    },
  } as unknown as ExtensionCommandContext;

  await command.handler("", ctx);
  const summary = "Replies: 2 · Output tokens: 38 · Tool calls: 1";
  assert.deepEqual(summaries, [summary]);
  const remove = events.on("luxass:charts:v1", (receive) => {
    const reply = receive as (api: unknown) => void;
    reply({
      render() {
        assert.fail("This example needs a viewer, not a PNG");
      },
    });
  });
  await command.handler("", ctx);
  assert.equal(summaries.pop(), summary);
  remove();
  charts(pi);
  // An unbounded bar series would exceed the 500-bar limit.
  for (let i = 0; i < 501; i++) branch.push(branch[1]!);
  await command.handler("", ctx);
  assert.equal(chartsShown, 1);
  branch.length = 3;
  setCapabilities({ ...capabilities, images: null });
  await command.handler("", ctx);
  assert.equal(chartsShown, 1);
  assert.deepEqual(summaries, [summary, summary]);
  branch.length = 0;
  await command.handler("", ctx);
  assert.equal(summaries.at(-1), "No assistant replies on this branch yet.");
});
