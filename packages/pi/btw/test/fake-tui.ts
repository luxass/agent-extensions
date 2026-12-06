import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui";

import { createOverlay } from "../src/overlay.ts";
import type { BtwState, Exchange } from "../src/session.ts";

/** Pi's Markdown theme reads the active theme from this global, as Pi's theme module does. */
const PI_THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");

/** Distinct SGR codes per color, so styling shows in output and widths stay correct. */
function sgr(open: string, close: string, text: string): string {
  return `\u001b[${open}m${text}\u001b[${close}m`;
}

/** A 256-color code derived from the color's name, so it does not depend on the order of calls. */
function colorCode(color: string): number {
  let hash = 7;
  for (let index = 0; index < color.length; index += 1) {
    hash = (hash * 31 + color.charCodeAt(index)) % 216;
  }
  return 16 + hash;
}

let calls = 0;

const countingTheme = {
  fg: (color: string, text: string) => {
    calls += 1;
    return sgr(`38;5;${colorCode(color)}`, "39", text);
  },
  bg: (color: string, text: string) => {
    calls += 1;
    return sgr(`48;5;${colorCode(color)}`, "49", text);
  },
  bold: (text: string) => {
    calls += 1;
    return sgr("1", "22", text);
  },
  italic: (text: string) => {
    calls += 1;
    return sgr("3", "23", text);
  },
  underline: (text: string) => {
    calls += 1;
    return sgr("4", "24", text);
  },
  strikethrough: (text: string) => {
    calls += 1;
    return sgr("9", "29", text);
  },
};

/**
 * A theme that styles text with real escape codes and counts every styling call. It is also
 * installed as Pi's active theme, so the Markdown in answers is counted too.
 */
export const theme = countingTheme as unknown as Theme;
(globalThis as Record<symbol, unknown>)[PI_THEME_KEY] = countingTheme;

export const styling = {
  calls: () => calls,
  reset: () => {
    calls = 0;
  },
};

export function assistantAnswer(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "stop",
    timestamp: 0,
  } as AssistantMessage;
}

export function exchange(index: number, text: string): Exchange {
  return { question: `Question ${index} about the **code**?`, answer: assistantAnswer(text) };
}

/** `count` paragraphs that each have bold text, so every paragraph costs styling calls. */
export function paragraphs(count: number, prefix = "Paragraph"): string {
  return Array.from(
    { length: count },
    (_, index) => `${prefix} ${index} has **bold** and *italic* words that wrap at narrow widths.`,
  ).join("\n\n");
}

/** Opens the popover on a small fake of Pi's TUI, the way /btw does. */
export function openOverlay(state: BtwState, rows = 30) {
  const tui = { terminal: { rows }, mode: "inline", requestRender() {} } as unknown as TUI;
  return createOverlay({
    tui,
    theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    title: "gpt-side",
    state,
    onAsk() {},
    onEscape() {},
  });
}
