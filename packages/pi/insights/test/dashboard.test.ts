import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getCapabilities,
  KeybindingsManager,
  setCapabilities,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";

import { dashboardLines } from "../src/dashboard-layout.ts";
import { openDashboard, type DashboardPage, type DashboardTab } from "../src/dashboard.ts";

function sample(): DashboardPage {
  return {
    subtitle: "7 days · All projects",
    metrics: [
      ["Spend", "$1,097.41"],
      ["Tokens", "2.02B"],
      ["Cache hit", "98%"],
      ["Active days", "7/7"],
    ],
    sections: [
      {
        title: "Daily spend",
        rows: [
          { label: "Dec 11", amount: 30, detail: "70.96M", value: "$30.00" },
          { label: "Dec 12", amount: 150, detail: "258.07M", value: "$150.00" },
        ],
      },
      { title: "Projects", pair: true, rows: [{ label: "東京", value: "$23.04", amount: 23 }] },
      { title: "Models", rows: [{ label: "Example", value: "$1.23", amount: 1 }] },
    ],
    warning: "2 skipped",
    chart: { panels: ["Builds", "Time", "Size"].map((title) => ({ title, marks: [] })) },
    replacedSections: 1,
  };
}

test("aligned values, responsive ranking columns and narrow terminals", () => {
  for (const width of [1, 16, 42, 87, 88, 110]) {
    const lines = dashboardLines(sample(), width);
    assert.ok(lines.every((line) => visibleWidth(line) <= width));
    if (width < 42) continue;
    const days = lines.filter((line) => line.startsWith("Dec"));
    assert.equal(days.length, 2);
    assert.equal(visibleWidth(days[0]!), visibleWidth(days[1]!));
    assert.match(days[0]!, /^Dec 11  █/);
    assert.equal(
      lines.some((line) => /Projects +Models/.test(line)),
      width >= 88,
    );
  }
});

type Factory = (
  tui: unknown,
  theme: Theme,
  keys: KeybindingsManager,
  done: (value: string) => void,
) => Component & { dispose?: () => void };

function host(inputs: string[], provider?: unknown) {
  const frames: string[][] = [];
  let stop: (() => void) | undefined;
  const pi = {
    on(_event: string, handler: () => void) {
      stop = handler;
      return () => {
        stop = undefined;
      };
    },
    events: {
      emit(_event: string, callback: (api: unknown) => void) {
        callback(provider);
      },
    },
  } as unknown as ExtensionAPI;
  const theme = {
    fg: (color: string, value: string) => (color === "warning" ? "Warning: " + value : value),
    bold: (value: string) => value,
  } as Theme;
  const ctx = {
    mode: "tui",
    sessionManager: { getSessionId: () => "current" },
    ui: {
      theme,
      custom(factory: Factory) {
        let result: string | undefined;
        const component = factory(
          { terminal: { rows: 30 }, requestRender() {} },
          theme,
          new KeybindingsManager(TUI_KEYBINDINGS),
          (value) => {
            result = value;
          },
        );
        while (true) {
          const lines = [...component.render(100)];
          frames.push(lines);
          const input = inputs.shift();
          assert.ok(input, "panel did not close");
          if (input === "shutdown") stop?.();
          else component.handleInput?.(input);
          if (result) break;
        }
        component.dispose?.();
        return result;
      },
    },
  } as unknown as ExtensionCommandContext;
  return {
    frames,
    run: (tabs: DashboardTab[]) => openDashboard(pi, ctx, tabs, "Overview"),
    stopped: () => !stop,
  };
}

test("tabs load lazily, wrap, reuse snapshots and refresh on demand", async () => {
  const calls: string[] = [];
  const tabs = ["Overview", "Projects", "Trace"].map((label) => ({
    label,
    load() {
      calls.push(label);
      return sample();
    },
  }));
  const app = host(["\x1b[D", "\t", "r", "shutdown"]);
  await app.run(tabs);
  assert.deepEqual(calls, ["Overview", "Trace", "Overview"]);
  assert.ok(app.stopped());
  assert.deepEqual(
    app.frames[0]!.filter((line) => line.startsWith("Warning:")),
    ["Warning: 2 skipped"],
  );
});

test("scroll a long report with a fixed heading and footer, then run its action", async () => {
  const page = sample();
  page.sections[0]!.rows = Array.from({ length: 30 }, (_, i) => ({
    label: "Day " + i,
    value: "$20",
  }));
  let ran = false;
  page.action = {
    label: "Inspect",
    async run() {
      ran = true;
      return "close";
    },
  };
  const app = host(["\x1b[6~", "\r"]);
  await app.run([{ label: "Overview", load: () => page }]);
  assert.ok(ran);
  assert.doesNotMatch(app.frames[0]!.join("\n"), /Day 29/);
  assert.match(app.frames[1]!.join("\n"), /Day 29/);
  assert.equal(app.frames[1]![0], app.frames[0]![0]);
  assert.match(app.frames[1]!.at(-1)!, /Esc Close/);
});

test("embed just the plots, retain native metrics and rankings and switch to the next plot", async (t) => {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const tabs = [{ label: "Overview", load: sample }];
  const dispose = t.mock.fn();
  const plot = { render: () => ["single"], invalidate() {}, dispose };
  const app = host(["]", "c", "q"], {
    async createComponent(spec: unknown) {
      assert.deepEqual(spec, { marks: [] });
      return plot;
    },
    createGrid({ children }: { children: unknown[] }) {
      assert.equal(children.length, 2);
      return { ...plot, render: () => ["pair"] };
    },
  });
  await app.run(tabs);
  const first = app.frames[0]!.join("\n");
  assert.match(first, /Builds +Time/);
  assert.match(first, /pair/);
  assert.match(first, /2.02B/);
  assert.match(first, /Projects +Models/);
  assert.doesNotMatch(first, /Daily spend/);
  assert.match(app.frames[1]!.join("\n"), /single/);
  assert.match(app.frames[2]!.join("\n"), /Daily spend/);
  assert.equal(dispose.mock.callCount(), 4);
});

test("old or failing chart providers retain native data without calling the legacy renderer", async (t) => {
  const capabilities = getCapabilities();
  t.after(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const render = t.mock.fn();
  for (const provider of [
    { render },
    {
      createComponent() {
        throw new Error("unsupported");
      },
    },
    {
      createComponent: () => ({
        render() {
          throw new Error("bad image");
        },
        dispose() {},
      }),
    },
  ]) {
    const app = host(["q"], provider);
    await app.run([{ label: "Overview", load: sample }]);
    assert.match(app.frames[0]!.join("\n"), /Daily spend/);
  }
  assert.equal(render.mock.callCount(), 0);
});
