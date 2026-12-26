import type { AssistantMessage } from "@earendil-works/pi-ai";
import { KeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui";
import { afterAll, expect, it, vi } from "vitest";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import { createOverlay } from "../src/overlay.ts";
import type { BtwState, Exchange } from "../src/session.ts";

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
function openOverlay(state: BtwState, onAsk: (question: string) => void = vi.fn()) {
  const tui = { terminal: { rows: 30 }, mode: "inline", requestRender() {} } as unknown as TUI;
  return createOverlay({
    tui,
    theme: styling.theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    title: "gpt-side",
    state,
    onAsk,
    onEscape() {},
  });
}

const WIDTH = 72;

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
