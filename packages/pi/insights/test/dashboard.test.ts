import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getCapabilities,
  KeybindingsManager,
  setCapabilities,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";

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

it("aligned values, responsive ranking columns and narrow terminals", () => {
  for (const width of [1, 16, 42, 87, 88, 110]) {
    const lines = dashboardLines(sample(), width);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBeTruthy();
    if (width < 42) continue;
    const days = lines.filter((line) => line.startsWith("Dec"));
    expect(days).toHaveLength(2);
    expect(visibleWidth(days[0]!)).toBe(visibleWidth(days[1]!));
    expect(days[0]!).toMatch(/^Dec 11  ▄/);
    expect(lines.some((line) => /Projects +Models/.test(line))).toBe(width >= 88);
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
          if (!input) expect.fail("panel did not close");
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

it("tabs load lazily, wrap, reuse snapshots and refresh on demand", async () => {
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
  expect(calls).toStrictEqual(["Overview", "Trace", "Overview"]);
  expect(app.stopped()).toBeTruthy();
  expect(app.frames[0]!.filter((line) => line.startsWith("Warning:"))).toStrictEqual([
    "Warning: 2 skipped",
  ]);
});

it("scroll a long report with a fixed heading and footer, then run its action", async () => {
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
  expect(ran).toBeTruthy();
  expect(app.frames[0]!.join("\n")).not.toMatch(/Day 29/);
  expect(app.frames[1]!.join("\n")).toMatch(/Day 29/);
  expect(app.frames[1]![0]).toBe(app.frames[0]![0]);
  expect(app.frames[1]!.at(-1)!).toMatch(/Esc Close/);
});

it("embed just the plots, retain native metrics and rankings and switch to the next plot", async (t) => {
  const capabilities = getCapabilities();
  t.onTestFinished(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const tabs = [{ label: "Overview", load: sample }];
  const dispose = vi.fn();
  const plot = { render: () => ["single"], invalidate() {}, dispose };
  const app = host(["]", "c", "q"], {
    async createComponent(spec: unknown) {
      expect(spec).toStrictEqual({ marks: [] });
      return plot;
    },
    createGrid({ children }: { children: unknown[] }) {
      expect(children).toHaveLength(2);
      return { ...plot, render: () => ["pair"] };
    },
  });
  await app.run(tabs);
  const first = app.frames[0]!.join("\n");
  expect(first).toMatch(/Builds +Time/);
  expect(first).toMatch(/pair/);
  expect(first).toMatch(/2.02B/);
  expect(first).toMatch(/Projects +Models/);
  expect(first).not.toMatch(/Daily spend/);
  expect(app.frames[1]!.join("\n")).toMatch(/single/);
  expect(app.frames[2]!.join("\n")).toMatch(/Daily spend/);
  expect(dispose).toHaveBeenCalledTimes(4);
});

it("old or failing chart providers retain native data without calling the legacy renderer", async (t) => {
  const capabilities = getCapabilities();
  t.onTestFinished(() => setCapabilities(capabilities));
  setCapabilities({ ...capabilities, images: "kitty" });
  const render = vi.fn();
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
    expect(app.frames[0]!.join("\n")).toMatch(/Daily spend/);
  }
  expect(render).toHaveBeenCalledTimes(0);
});
