import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

import { emptySubagentUsage, SUBAGENT_USAGE_KIND } from "../src/costs.ts";
import { SUBAGENT_RECORD_ENTRY, SubagentManager, type SubagentRecord } from "../src/manager.ts";
import { readSubagentSettings } from "../src/settings.ts";
import { openSubagentTimeline } from "../src/ui/agent-timeline.ts";
import { countingTheme, sampleRecord } from "./fixtures.ts";

type TextFactory = (
  tui: undefined,
  theme: Theme,
  keys: { matches(data: string, key: string): boolean },
  done: () => void,
) => Component;

function timelineHost(saved: SubagentRecord[] = []) {
  const events = new EventEmitter();
  const pi = {
    events,
    on(event: string, listener: () => void) {
      events.on(event, listener);
      return () => events.off(event, listener);
    },
  } as unknown as ExtensionAPI;
  const entries: unknown[] = saved.map((data) => ({
    type: "custom",
    customType: SUBAGENT_RECORD_ENTRY,
    data,
  }));
  const text: string[] = [];
  const ctx = {
    mode: "tui",
    sessionManager: { getEntries: () => entries },
    ui: {
      notify: (message: string) => text.push(message),
      custom(factory: TextFactory) {
        const keys = { matches: (data: string, key: string) => data === key };
        let closed = false;
        const panel = factory(undefined, countingTheme().theme, keys, () => (closed = true));
        text.push(panel.render(120).join("\n"));
        panel.handleInput?.("tui.select.cancel");
        assert.ok(closed);
      },
    },
  } as unknown as ExtensionCommandContext;
  const settings = readSubagentSettings(undefined, assert.fail);
  const manager = new SubagentManager(pi, ctx, "main-session", new Map(), settings);
  return {
    ctx,
    events,
    entries,
    manager,
    text,
    open: () => openSubagentTimeline(pi, ctx, manager),
  };
}

test("the timeline keeps overlapping runs and continuations distinct across restore", async () => {
  const first = sampleRecord({ startedAt: 1000, endedAt: 4000 });
  const second = sampleRecord({ run: 2, startedAt: 4000, endedAt: 4000, partial: true });
  const stopped = sampleRecord({
    id: "b",
    name: "review-tests",
    status: "stopped",
    stoppedBy: "model",
    startedAt: 2500,
    endedAt: 3000,
  });
  const host = timelineHost([first, stopped, second, second]);
  const usage = emptySubagentUsage();
  usage.input = 10;
  usage.cost.total = 0.123456789123456;
  host.entries.push({ type: "usage", kind: SUBAGENT_USAGE_KIND, usage });
  host.manager.restore();
  const calls: unknown[] = [];
  host.events.on("luxass:charts:v1", (receive: (api: unknown) => void) => {
    receive({
      async show(ctx: ExtensionCommandContext, spec: unknown) {
        calls.push(ctx, spec);
        return true;
      },
    });
  });
  await host.open();
  assert.deepEqual(calls, [
    host.ctx,
    {
      title: "Session snapshot · 3 timed runs",
      metrics: [
        { label: "Wall time", value: 3, format: "duration" },
        { label: "Summed run time", value: 3.5, format: "duration" },
        { label: "Reported tokens", value: 48_900, format: "integer" },
        { label: "Session agent cost", value: 0.123457, format: "currency" },
      ],
      panels: [
        {
          title: "Agent timeline",
          horizontal: true,
          x: [
            "auth-review #1 · completed · 3s",
            "review-tests #1 · stopped · 0.5s",
            "auth-review #2 · partial · 0s",
          ],
          yAxis: { format: "duration" },
          marks: [{ type: "interval", start: [0, 1.5, 3], end: [3, 2, 3], color: "teal" }],
        },
      ],
    },
  ]);
  assert.deepEqual(host.text, []);
  assert.equal(host.events.listenerCount("session_shutdown"), 0);
});

test("only live runs end at the snapshot, never at the queue or reload time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5000 });
  const host = timelineHost([
    sampleRecord({ id: "lost", status: "running", startedAt: 10, endedAt: undefined }),
    sampleRecord({ id: "missing", status: "failed", startedAt: 1, endedAt: undefined }),
    sampleRecord({ id: "backwards", startedAt: 100, endedAt: 99 }),
    sampleRecord({ id: "invalid", startedAt: NaN, endedAt: 100 }),
    sampleRecord({ id: "never", status: "stopped", startedAt: undefined }),
  ]);
  host.manager.restore();
  const add = (record: SubagentRecord) => host.manager.records.set(record.id, record);
  add(sampleRecord({ id: "queue", status: "queued", startedAt: undefined, endedAt: undefined }));
  await host.open();
  assert.deepEqual(host.text, ["No timed agent runs in this session · 1 queued."]);

  add(sampleRecord({ id: "a", name: "a", status: "interrupted", startedAt: 0, endedAt: 500 }));
  add(sampleRecord({ id: "b", name: "b", status: "running", startedAt: 2000, endedAt: undefined }));
  add(
    sampleRecord({ id: "c", name: "c", status: "stopping", startedAt: 4000, endedAt: undefined }),
  );
  await host.open();
  const panel = host.text[1]!;
  assert.match(panel, /3 timed runs · 1 queued/);
  assert.match(panel, /Wall time: 5s · Summed run time: 4.5s/);
  assert.match(panel, /0s–0.5s  a #1 · interrupted/);
  assert.match(panel, /2s–5s  b #1 · running/);
  assert.match(panel, /4s–5s  c #1 · stopping/);
  assert.doesNotMatch(panel, /cost|auth-review/);
});

test("the latest twelve timed starts set the origin and totals, not the whole session", async () => {
  const host = timelineHost(
    Array.from({ length: 13 }, (_, index) =>
      sampleRecord({ run: index + 1, startedAt: index * 1000, endedAt: index * 1000 + 1 }),
    ),
  );
  host.manager.restore();
  await host.open();
  const panel = host.text[0]!;
  assert.match(panel, /latest 12 of 13 timed runs/);
  assert.match(panel, /Wall time: 11.001s · Summed run time: 0.012s · Reported tokens: 195600/);
  assert.match(panel, /0s–0.001s  auth-review #2 /);
  assert.match(panel, /11s–11.001s  auth-review #13 /);
  assert.doesNotMatch(panel, /auth-review #1 /);
});

test("a failed run can have zero duration and no reported usage", async () => {
  const host = timelineHost([
    sampleRecord({
      status: "failed",
      startedAt: 0,
      endedAt: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }),
  ]);
  host.manager.restore();
  await host.open();
  const panel = host.text[0]!;
  assert.match(panel, /Wall time: 0s · Summed run time: 0s/);
  assert.match(panel, /0s–0s  auth-review #1 · failed · 0s/);
  assert.doesNotMatch(panel, /tokens|cost/);
});

test("Charts is optional, looked up each time, and cannot reopen text after shutdown", async () => {
  const host = timelineHost([sampleRecord()]);
  host.manager.restore();
  const providers = [
    { render: () => assert.fail("the old API cannot show a timeline") },
    { show: async () => false },
    { show: async () => Promise.reject(new Error("unsupported mark")) },
    { show: async () => true },
    { show: async () => false },
  ];
  host.events.on("luxass:charts:v1", (receive: (api: unknown) => void) =>
    receive(providers.shift()),
  );
  for (let i = 0; i < 4; i++) await host.open();
  assert.equal(host.text.length, 3);
  for (const panel of host.text) assert.match(panel, /0s–124s  auth-review #1 · completed/);
  const pending = host.open();
  host.events.emit("session_shutdown");
  await pending;
  assert.equal(host.text.length, 3);
  assert.equal(host.events.listenerCount("session_shutdown"), 0);
});
