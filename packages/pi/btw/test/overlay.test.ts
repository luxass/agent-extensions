import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui";
import { afterAll, expect, it, vi } from "vitest";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import btw from "../src/index.ts";
import { createOverlay } from "../src/overlay.ts";
import type { BtwState, Exchange } from "../src/session.ts";
import { fakeModelRegistry, MAIN_MODEL, SIDE_MODEL } from "./fake-pi.ts";

// Pi's Markdown renderer reads the active theme from this global.
const styling = countingTheme();
vi.stubGlobal(Symbol.for("@earendil-works/pi-coding-agent:theme"), styling.theme);
afterAll(() => {
  vi.unstubAllGlobals();
});

function exchange(index: number, text: string): Exchange {
  return {
    question: `Question ${index} about the **code**?`,
    answer: {
      role: "assistant",
      content: [{ type: "text", text }],
      stopReason: "stop",
      timestamp: 0,
    } as AssistantMessage,
  };
}

/** `count` paragraphs that each have bold text, so every paragraph costs styling calls. */
function paragraphs(count: number, prefix = "Paragraph"): string {
  return Array.from(
    { length: count },
    (_, index) => `${prefix} ${index} has **bold** and *italic* words that wrap at narrow widths.`,
  ).join("\n\n");
}

/** Opens the popover on a small fake of Pi's TUI, the way /btw does. */
function openOverlay(
  state: BtwState,
  onAsk: (question: string) => void = vi.fn(),
  actions: Pick<Parameters<typeof createOverlay>[0], "copy" | "onChange"> = { onChange: vi.fn() },
) {
  const tui = { terminal: { rows: 30 }, mode: "inline", requestRender() {} } as unknown as TUI;
  return createOverlay({
    tui,
    theme: styling.theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    title: () => "gpt-side",
    getModel: () => MAIN_MODEL,
    getModels: () => [MAIN_MODEL, SIDE_MODEL],
    ...actions,
    state,
    onAsk,
    onEscape() {},
  });
}

const WIDTH = 72;

it("restores BTW choices on resume and reverts to defaults on another branch", async () => {
  const history: unknown[] = [];
  const handlers = new Map<string, (event: unknown, ctx: ExtensionCommandContext) => void>();
  let command!: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
  btw({
    getSettings: () => ({ btw: { thinking: "medium" } }),
    getThinkingLevel: () => "high",
    registerCommand(_name: string, options: { handler: typeof command }) {
      command = options.handler;
    },
    on(name: string, handler: (event: unknown, ctx: ExtensionCommandContext) => void) {
      handlers.set(name, handler);
    },
    appendEntry(customType: string, data: unknown) {
      history.push({ type: "custom", customType, data });
    },
  } as unknown as ExtensionAPI);
  let keys = ["\x1bm", "\x1b[B", "\r", "\x1bt", "l", "o", "w", "\r"];
  const titles: string[] = [];
  const ctx = {
    model: MAIN_MODEL,
    modelRegistry: { ...fakeModelRegistry, getAvailable: () => [SIDE_MODEL] },
    sessionManager: { getBranch: () => history },
    ui: {
      custom(factory: (...args: unknown[]) => ReturnType<typeof createOverlay>) {
        const overlay = factory(
          { terminal: { rows: 30 }, requestRender() {} },
          styling.theme,
          new KeybindingsManager(TUI_KEYBINDINGS),
          vi.fn(),
        );
        for (const key of keys) overlay.handleInput!(key);
        titles.push(overlay.render(100)[0]!);
      },
    },
  } as unknown as ExtensionCommandContext;
  await command("", ctx);
  keys = [];
  const saved = history.splice(0);
  handlers.get("session_tree")!({}, ctx);
  await command("", ctx);
  history.push(...saved);
  handlers.get("session_start")!({}, ctx);
  await command("", ctx);
  expect(titles[0]).toContain("gpt-side · low");
  expect(titles[1]).toContain("claude-main · medium");
  expect(titles[2]).toBe(titles[0]);
});

it("filters model and thinking choices without replacing a draft", () => {
  const onChange = vi.fn();
  const ask = vi.fn();
  const overlay = openOverlay({ thread: [], busy: false }, ask, { onChange });
  for (const key of ["a", "\x1bm", "s", "i", "d", "e"]) overlay.handleInput!(key);
  expect(overlay.render(WIDTH).join("\n")).toContain("openai/gpt-side");
  for (const key of ["\r", "\x1bt", "l", "o", "w", "\r", "\x1bm", "\x1b", "\r"])
    overlay.handleInput!(key);
  expect(onChange.mock.calls).toEqual([[{ model: "openai/gpt-side" }], [{ thinking: "low" }]]);
  expect(ask).toHaveBeenCalledExactlyOnceWith("a");
});

it("copies only completed BTW text while streaming and blocks model changes", () => {
  const copy = vi.fn(async (_text: string) => {});
  const onChange = vi.fn();
  const state = streamingState(0, "partial");
  state.thread.push(exchange(1, "**Done**"));
  const overlay = openOverlay(state, vi.fn(), { copy, onChange });
  for (const key of ["\x1bm", "\r", "\x1bc", "\x1bl", "q", "u", "e", "\r", "\x1bl", "\r"])
    overlay.handleInput!(key);
  expect(onChange).not.toHaveBeenCalled();
  expect(copy.mock.calls).toEqual([
    ["**Done**"],
    ["Question 1 about the **code**?"],
    ["## Question 1\n\nQuestion 1 about the **code**?\n\n## Answer 1\n\n**Done**"],
  ]);
});

it("Shift+Enter adds a visible line and Enter asks the whole question", () => {
  const onAsk = vi.fn();
  const overlay = openOverlay({ thread: [], busy: false }, onAsk);
  const height = overlay.render(WIDTH).length;
  overlay.handleInput!("a");
  overlay.handleInput!("\x1b[13;2u");
  overlay.handleInput!("b");
  expect(onAsk).not.toHaveBeenCalled();
  const lines = overlay.render(WIDTH);
  expect(lines).toHaveLength(height);
  expect(lines.at(-3)).toContain("a");
  expect(lines.at(-2)).toContain("b");
  overlay.handleInput!("\r");
  expect(onAsk).toHaveBeenCalledExactlyOnceWith("a\nb");
});

it("keeps a multiline draft when Enter is pressed during an answer", () => {
  const state = streamingState(0, "");
  const onAsk = vi.fn();
  const overlay = openOverlay(state, onAsk);
  for (const key of ["a", "\n", "b", "\r"]) overlay.handleInput!(key);
  expect(onAsk).not.toHaveBeenCalled();

  state.busy = false;
  overlay.render(WIDTH);
  overlay.handleInput!("\x1b[A");
  overlay.handleInput!("!");
  overlay.handleInput!("\r");
  expect(onAsk).toHaveBeenCalledExactlyOnceWith("a!\nb");
});

/** An answer with the Markdown blocks a model streams: headings, lists, code, tables, and quotes. */
const RICH_ANSWER = [
  "## Findings",
  paragraphs(3),
  "- first item with `code`\n- second item\n\n- loose item after a blank line",
  "1. one\n2. two",
  "```\nconst answer = 42;\n\nconsole.log(answer);\n```",
  "| file | change |\n|---|---|\n| overlay.ts | cache lines |",
  "> a quoted ~~line~~ with a [link](https://example.com)",
  "<!-- hidden -->",
  "Done.",
].join("\n\n");

function streamingState(threadSize: number, text: string): BtwState {
  return {
    thread: Array.from({ length: threadSize }, (_, index) => exchange(index, paragraphs(4))),
    busy: true,
    pending: { question: "Why is it slow?", text, tools: [] },
  };
}

function stylingForRender(overlay: ReturnType<typeof openOverlay>): number {
  return styling.measure(() => overlay.render(WIDTH));
}

it("a streaming popover renders the same as a freshly opened one", () => {
  const state = streamingState(2, "");
  const overlay = openOverlay(state);

  for (let end = 1; end <= RICH_ANSWER.length; end += 7) {
    state.pending!.text = RICH_ANSWER.slice(0, end).trim();
    expect(overlay.render(WIDTH), `at ${end} chars`).toStrictEqual(
      openOverlay(state).render(WIDTH),
    );
  }

  state.pending!.tools.push({ id: "1", name: "read", detail: "src/overlay.ts", status: "running" });
  expect(overlay.render(WIDTH)).toStrictEqual(openOverlay(state).render(WIDTH));

  // The answer finishes: it joins the thread and the pending exchange is cleared.
  state.thread.push(exchange(2, RICH_ANSWER));
  state.pending = undefined;
  state.busy = false;
  expect(overlay.render(WIDTH)).toStrictEqual(openOverlay(state).render(WIDTH));

  // Replace only the thread. A resize would already invalidate the cache.
  state.thread = state.thread.map((_, index) => exchange(index + 10, paragraphs(2, "Restored")));
  const restored = overlay.render(WIDTH);
  expect(restored.join("\n")).toContain("Restored");
  expect(restored).toStrictEqual(openOverlay(state).render(WIDTH));
  expect(overlay.render(WIDTH - 20)).toStrictEqual(openOverlay(state).render(WIDTH - 20));

  // A comment alone shows nothing, which Markdown's render cache reports differently.
  state.pending = { question: "And now?", text: "<!-- hidden -->", tools: [] };
  overlay.render(WIDTH);
  expect(overlay.render(WIDTH)).toStrictEqual(openOverlay(state).render(WIDTH));
});

it("rendering again without changes does the same work for a short and a long thread", () => {
  const short = openOverlay(streamingState(1, paragraphs(1)));
  const long = openOverlay(streamingState(15, paragraphs(40)));
  short.render(WIDTH);
  long.render(WIDTH);

  // Keystrokes and scrolling render again with the same thread and answer.
  expect(stylingForRender(long)).toBe(stylingForRender(short));
});

it("streaming more text restyles only the end of the answer", () => {
  const shortState = streamingState(0, paragraphs(2));
  const longState = streamingState(0, paragraphs(40));
  const short = openOverlay(shortState);
  const long = openOverlay(longState);
  short.render(WIDTH);
  long.render(WIDTH);

  shortState.pending!.text += " More **streamed** words.";
  longState.pending!.text += " More **streamed** words.";

  expect(stylingForRender(long)).toBe(stylingForRender(short));
  expect(long.render(WIDTH).join("\n")).toContain("streamed");
});

it("invalidate restyles the thread and the answer", () => {
  const overlay = openOverlay(streamingState(3, paragraphs(5)));
  const firstRender = stylingForRender(overlay);
  const unchanged = stylingForRender(overlay);

  overlay.invalidate();

  expect(unchanged).toBeLessThan(firstRender);
  expect(stylingForRender(overlay)).toBe(firstRender);
});
