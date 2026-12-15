import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
  createEventBus,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type KeybindingsManager as PiKeybindingsManager,
  type RegisteredCommand,
} from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  KeybindingsManager,
  setCapabilities,
  TUI_KEYBINDINGS,
  type TUI,
} from "@earendil-works/pi-tui";

import { analyze, tokenCount } from "../src/analysis.ts";
import { costDashboard } from "../src/chart.ts";
import { money } from "../src/format.ts";
import costExplorer from "../src/index.ts";
import { countingTheme, KEYS, sampleSession } from "./fixtures.ts";

test("the dashboard uses all branches and limits only the prompt series", () => {
  const { entries, branchIds } = sampleSession(20);
  const analysis = analyze(entries, branchIds);
  const chart = costDashboard(analysis);
  assert.ok(analysis.offBranchCost > 0);
  assert.equal(chart.title, `Session cost · ${money(analysis.total.cost.total)}`);
  assert.match(chart.subtitle, /with zero reported cost/);
  assert.equal(chart.metrics[0]?.value, 60);
  assert.equal(chart.metrics[1]?.value, tokenCount(analysis.total));
  const [prompts, models] = chart.panels;
  assert.deepEqual(
    prompts?.x,
    Array.from({ length: 16 }, (_, i) => i + 5),
  );
  assert.deepEqual(
    prompts?.marks[0]?.y,
    analysis.turns.slice(4).map((turn) => turn.totals.cost.total),
  );
  assert.deepEqual(
    models?.marks[0]?.y,
    analysis.models.map((model) => model.totals.cost.total),
  );
  assert.ok(!JSON.stringify(chart).includes(analysis.turns[5]!.prompt));
});

test("model labels stay distinct and Other keeps the full cost of the remaining models", () => {
  const { entries, branchIds } = sampleSession(1, 1);
  const analysis = analyze(entries, branchIds);
  analysis.models = Array.from({ length: 9 }, (_, i) => ({
    ...analysis.models[0]!,
    key: `provider/long-model-name-with-the-same-prefix-${i}`,
    model: `long-model-name-with-the-same-prefix-${i}`,
  }));
  const [models] = costDashboard(analysis).panels;
  assert.ok(models);
  assert.equal(new Set<string | number>(models.x).size, 7);
  assert.match(String(models.x[0]), /long-model-.*….*-0$/);
  assert.ok(!models.x.join("").includes(KEYS.escape));
  assert.equal(models.x.at(-1), "Other (3)");
  assert.equal(models.marks[0]?.y.at(-1), 3 * analysis.models[0]!.totals.cost.total);
});

test("one prompt and model gets a token breakdown, without inventing a cache hit rate", () => {
  const { entries, branchIds } = sampleSession(1, 1);
  const analysis = analyze(entries, branchIds);
  const { cost } = analysis.total;
  analysis.total.input = analysis.total.cacheRead = analysis.total.cacheWrite = 0;
  const chart = costDashboard(analysis);
  assert.equal(chart.panels.length, 1);
  assert.deepEqual(chart.panels[0]?.marks[0]?.y, [
    cost.input,
    cost.output,
    cost.cacheRead,
    cost.cacheWrite,
  ]);
  assert.ok(!chart.metrics.some((metric) => metric.label === "Cache hit"));
});

test("a provider bill overrides the catalog estimate, including a confirmed zero charge", () => {
  const { entries, branchIds } = sampleSession(2, 1);
  const bills = [0.2, 0];
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    entry.message.usage.cost = {
      input: 0.1,
      output: 0.05,
      cacheRead: 0,
      cacheWrite: 0,
      total: bills.shift()!,
      totalFromProvider: true,
    };
  }
  const chart = costDashboard(analyze(entries, branchIds));
  assert.equal(chart.title, `Session cost · ${money(0.2)}`);
  assert.equal(chart.panels[1]?.title, "Cost by model");
  assert.deepEqual(chart.panels[1]?.marks[0]?.y, [0.2]);
  assert.match(chart.subtitle, /1 usage record with zero reported cost/);
});

function setup(t: TestContext) {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });

  const events = createEventBus();
  const commands = new Map<string, RegisteredCommand>();
  const listeners = new Map<string, () => void>();
  const pi = {
    events,
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
    on(name: string, handler: () => void) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  } as unknown as ExtensionAPI;
  costExplorer(pi);
  const command = commands.get("cost");
  assert.ok(command);
  const session = sampleSession();
  const messages: string[] = [];
  const views: string[] = [];
  const { theme } = countingTheme();
  const keys = new KeybindingsManager(TUI_KEYBINDINGS) as PiKeybindingsManager;
  const ctx = {
    mode: "tui",
    sessionManager: {
      getBranch: () => session.entries.filter((entry) => session.branchIds.has(entry.id)),
      getEntries: () => session.entries,
    },
    ui: {
      theme,
      notify: (message: string) => messages.push(message),
      async custom(
        factory: Parameters<ExtensionCommandContext["ui"]["custom"]>[0],
        options?: { overlay?: boolean },
      ) {
        views.push(options?.overlay ? "text" : "chart");
        const tui = { terminal: { rows: 35 }, requestRender() {} };
        let closed = false;
        const view = await factory(tui as TUI, theme, keys, () => {
          closed = true;
        });
        if (options?.overlay) {
          assert.match(view.render(110).join(""), /Overview/);
          view.handleInput?.("q");
          assert.ok(closed);
          return;
        }
        for (const width of [110, 50]) {
          tui.terminal.rows -= 6;
          view.invalidate();
          const lines = view.render(width);
          assert.ok(lines.length <= tui.terminal.rows);
          assert.ok(lines.some((line) => line.includes("\u001b_G")));
          assert.match(lines.at(-1)!, /Esc or q/);
        }
        view.handleInput?.(KEYS.escape);
        assert.ok(closed);
      },
    },
  } as unknown as ExtensionCommandContext;
  return {
    provide: (
      render: (spec: unknown, options: { theme: unknown; signal: AbortSignal }) => unknown,
      show?: (
        ctx: ExtensionCommandContext,
        spec: unknown,
        options: { signal: AbortSignal },
      ) => Promise<boolean>,
    ) =>
      events.on("luxass:charts:v1", (receive) => {
        const reply = receive as (api: unknown) => void;
        reply({ render, show });
      }),
    ctx,
    listeners,
    session,
    messages,
    views,
    theme,
    run: (args: string) => command.handler(args, ctx),
  };
}

test("/cost chart prefers the Pi Charts viewer over a local image", async (t) => {
  const { provide, ctx, listeners, session, views, messages, run } = setup(t);
  const render = t.mock.fn();
  const shown: unknown[] = [];
  provide(render, async (context, spec, { signal }) => {
    assert.equal(context, ctx);
    assert.equal(signal.aborted, false);
    shown.push(spec);
    return true;
  });
  await run("chart");
  assert.deepEqual(shown, [costDashboard(analyze(session.entries, session.branchIds))]);
  assert.equal(render.mock.callCount(), 0);
  assert.deepEqual(views, []);
  assert.deepEqual(messages, []);
  assert.equal(listeners.size, 0);
});

test("an unsupported or failed Pi Charts viewer opens the regular dialog", async (t) => {
  const { provide, listeners, views, messages, run } = setup(t);
  const render = t.mock.fn();
  const remove = provide(render, async () => false);
  await run("chart");
  remove();
  provide(render, async () => {
    throw new Error("viewer failed");
  });
  await run("chart");
  assert.match(messages.at(-1)!, /viewer failed/);
  assert.deepEqual(views, ["text", "text"]);
  assert.equal(render.mock.callCount(), 0);
  assert.equal(listeners.size, 0);
});

test("shutdown cancels the Pi Charts viewer without opening a fallback", async (t) => {
  const { provide, listeners, views, messages, run } = setup(t);
  const render = t.mock.fn();
  let aborted = false;
  provide(render, async (_ctx, _spec, { signal }) => {
    listeners.get("session_shutdown")!();
    aborted = signal.aborted;
    return false;
  });
  await run("chart");
  assert.equal(aborted, true);
  assert.equal(render.mock.callCount(), 0);
  assert.deepEqual(views, []);
  assert.deepEqual(messages, []);
  assert.equal(listeners.size, 0);
});

test("plain /cost stays text and /cost chart requests a themed snapshot only on demand", async (t) => {
  const { provide, listeners, session, views, messages, theme, run } = setup(t);
  const renders: unknown[] = [];
  const remove = provide((spec, options) => {
    renders.push([spec, options.theme]);
    return { data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", mimeType: "image/png" };
  });
  await run("");
  assert.equal(renders.length, 0);
  await run(" chart ");
  assert.deepEqual(renders, [[costDashboard(analyze(session.entries, session.branchIds)), theme]]);
  assert.deepEqual(messages, []);
  assert.equal(listeners.size, 0);
  remove();
  await run("chart");
  assert.deepEqual(views, ["text", "chart", "text"]);
  assert.equal(renders.length, 1);
  assert.match(messages.at(-1)!, /pi-charts/);
});

test("missing Charts, no images, renderer errors and no usage open the regular dialog", async (t) => {
  const { provide, listeners, session, messages, views, run } = setup(t);
  await run("chart");
  assert.match(messages.at(-1)!, /pi-charts/);
  provide(() => {
    throw new Error("render failed");
  });
  await run("chart");
  assert.match(messages.at(-1)!, /render failed/);
  session.entries.length = 0;
  await run("chart");
  assert.match(messages.at(-1)!, /No cost to chart/);
  setCapabilities({ ...getCapabilities(), images: null });
  await run("chart");
  assert.match(messages.at(-1)!, /inline images/);
  assert.deepEqual(views, ["text", "text", "text", "text"]);
  assert.equal(listeners.size, 0);
});

test("shutting down during rendering never opens a stale chart or text view", async (t) => {
  const { provide, listeners, views, messages, run } = setup(t);
  let aborted = false;
  provide((_spec, { signal }) => {
    listeners.get("session_shutdown")!();
    aborted = signal.aborted;
    signal.throwIfAborted();
  });
  await run("chart");
  assert.equal(aborted, true);
  assert.deepEqual(views, []);
  assert.deepEqual(messages, []);
  assert.equal(listeners.size, 0);
});
