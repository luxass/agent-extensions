import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { getMarkdownTheme, getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  Markdown,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
  type TUI,
} from "@earendil-works/pi-tui";

import { createControls, type BtwControls } from "./controls.ts";
import { answerText, type Exchange, type ToolRow } from "./session.ts";
import type { BtwThinkingLevel } from "./settings.ts";

const TOOL_ICONS = { running: "⚙", done: "✓", error: "✗" };
const TOOL_COLORS = { running: "dim", done: "success", error: "error" } as const;

/** The popover title: the side thread's model id, plus its thinking level unless that is off. */
export function formatBtwTitle(
  model: Model<Api> | undefined,
  thinkingLevel: BtwThinkingLevel,
): string {
  if (model == null) return "no model";
  return thinkingLevel === "off" ? model.id : `${model.id} · ${thinkingLevel}`;
}

interface OverlayOptions extends BtwControls {
  tui: TUI;
  theme: Theme;
  title: () => string;
  onAsk: (question: string) => void;
  onEscape: () => void;
}

export function createOverlay(options: OverlayOptions): Component & Focusable {
  const { tui, theme, keybindings, title, state, onAsk, onEscape } = options;
  const controls = createControls(options, () => tui.requestRender());
  const border = (text: string) => theme.fg("borderAccent", text);
  const input = new Editor(tui, { borderColor: border, selectList: getSelectListTheme() });
  let multiline = false;
  let answers = new WeakMap<AssistantMessage, Markdown>();
  // The streaming answer keeps one Markdown, so a render parses it only after its text changed,
  // and Markdown restyles only the blocks that changed.
  let pendingAnswer = new Markdown("", 0, 0, getMarkdownTheme());
  let pendingAnswerText = "";
  // Lines of the finished exchanges, rebuilt only when the thread or the width changes.
  let threadLines:
    | { thread: readonly Exchange[]; length: number; width: number; lines: readonly string[] }
    | undefined;
  let scrollTop = 0;
  let followEnd = true;
  let page = 1;
  let lineCount = 0;
  let thumbTop = 0;
  let thumbHeight = 1;
  let dragOffset: number | undefined;

  function scrollTo(top: number): void {
    const maxScroll = Math.max(0, lineCount - page);
    scrollTop = Math.max(0, Math.min(maxScroll, top));
    followEnd = scrollTop === maxScroll;
    tui.requestRender();
  }

  function dragThumb(y: number, offset: number): void {
    const track = page - thumbHeight;
    const ratio = track > 0 ? (y - 1 - offset) / track : 0;
    scrollTo(Math.round(ratio * Math.max(0, lineCount - page)));
  }

  input.onSubmit = (value) => {
    const question = value.trim();
    if (!question) return;
    followEnd = true;
    onAsk(question);
  };

  function markdown(answer: AssistantMessage, width: number): readonly string[] {
    let rendered = answers.get(answer);
    if (rendered == null) {
      rendered = new Markdown(answerText(answer), 0, 0, getMarkdownTheme());
      answers.set(answer, rendered);
    }
    return rendered.render(width);
  }

  function pendingMarkdown(text: string, width: number): readonly string[] {
    if (text !== pendingAnswerText) {
      pendingAnswer.setText(text);
      pendingAnswerText = text;
    }
    const lines = pendingAnswer.render(width);
    // A fresh Markdown returns [""] for text with nothing to show, such as only an HTML comment,
    // but its render cache returns []. Keep the fresh result.
    return lines.length > 0 ? lines : [""];
  }

  function question(text: string, width: number): string[] {
    return wrapTextWithAnsi(theme.fg("userMessageText", text), width - 2).map((line) =>
      theme.bg("userMessageBg", ` ${line}${" ".repeat(width - 2 - visibleWidth(line))} `),
    );
  }

  function answer(lines: readonly string[]): string[] {
    return lines.map((line) => theme.fg("borderAccent", "▎ ") + line);
  }

  function tool({ name, detail, status }: ToolRow, width: number): string {
    const line = `${theme.fg(TOOL_COLORS[status], TOOL_ICONS[status])} ${theme.fg("toolTitle", name)} ${theme.fg("dim", detail)}`;
    return truncateToWidth(line, width, "…");
  }

  function finishedThread(width: number): readonly string[] {
    const { thread } = state;
    if (
      threadLines?.thread === thread &&
      threadLines.length === thread.length &&
      threadLines.width === width
    ) {
      return threadLines.lines;
    }
    const lines: string[] = [];
    for (const exchange of thread) {
      lines.push(
        ...question(exchange.question, width),
        "",
        ...answer(markdown(exchange.answer, width - 2)),
        "",
      );
    }
    threadLines = { thread, length: thread.length, width, lines };
    return lines;
  }

  function transcript(width: number): string[] {
    const lines = [...finishedThread(width)];

    const { pending } = state;
    if (pending != null) {
      lines.push(
        ...question(pending.question, width),
        "",
        ...pending.tools.map((row) => tool(row, width)),
      );
      if (pending.text) lines.push(...pendingMarkdown(pending.text, width));
      if (pending.error != null)
        lines.push(...wrapTextWithAnsi(theme.fg("error", pending.error), width));
      if (state.busy) lines.push("", theme.fg("dim", "answering… esc to stop"));
    }

    if (lines.length > 0) return lines;
    return wrapTextWithAnsi(
      theme.fg(
        "dim",
        "Ask a side question. The main conversation is included as context. When you close, you can keep this thread or inject a summary into the main chat.",
      ),
      width,
    );
  }

  function row(content: string, width: number, right = border("│")): string {
    const fitted = truncateToWidth(content, width, "");
    return `${border("│")} ${fitted}${" ".repeat(Math.max(0, width - visibleWidth(fitted)))} ${right}`;
  }

  function edge(left: string, right: string, label: string, info: string, width: number): string {
    const fittedInfo = truncateToWidth(info, Math.max(0, width - 2), "");
    const fittedLabel = truncateToWidth(
      label,
      Math.max(0, width - 2 - visibleWidth(fittedInfo)),
      "…",
    );
    const fill = Math.max(0, width - visibleWidth(fittedLabel) - visibleWidth(fittedInfo) - 2);
    return (
      border(`${left}─`) + fittedLabel + border("─".repeat(fill)) + fittedInfo + border(`─${right}`)
    );
  }

  return {
    get focused() {
      return input.focused;
    },
    set focused(value: boolean) {
      input.focused = value;
    },

    render(width) {
      if (width < 5) return [truncateToWidth("btw", Math.max(0, width), "")];

      const inner = width - 2;
      const content = inner - 2;
      const menu = controls.menu;
      if (menu) {
        const height = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 3);
        const items = controls.choices();
        const start = Math.max(0, menu.index - height + 1);
        menu.filter.focused = input.focused;
        return [
          edge("┌", "┐", theme.fg("accent", " " + menu.title + " "), "", inner),
          row(menu.filter.render(content)[0] ?? "", content),
          ...Array.from({ length: height }, (_, i) => {
            const item = items[start + i];
            if (!item) return row(!items.length && i === 0 ? "No matches" : "", content);
            return row(
              start + i === menu.index ? theme.fg("accent", "› " + item.label) : "  " + item.label,
              content,
            );
          }),
          edge("└", "┘", " type to filter · ↑↓ choose · enter select · esc back ", "", inner),
        ];
      }
      // The popover already draws the editor's top and bottom borders.
      const draft = input.render(content).slice(1, -1);
      multiline = draft.length > 1;
      const height = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 3 - draft.length);
      page = height;

      const lines = transcript(content);
      lineCount = lines.length;
      const maxScroll = Math.max(0, lineCount - height);
      scrollTop = followEnd ? maxScroll : Math.min(scrollTop, maxScroll);
      thumbHeight = Math.max(1, Math.floor((height * height) / Math.max(height, lineCount)));
      thumbTop = maxScroll > 0 ? Math.round((scrollTop / maxScroll) * (height - thumbHeight)) : 0;
      const end = Math.min(lineCount, scrollTop + height);
      const visible = lines.slice(scrollTop, end);
      while (visible.length < height) visible.push("");
      const position = maxScroll > 0 ? ` ${scrollTop + 1}-${end}/${lineCount} ` : "";

      return [
        edge(
          "┌",
          "┐",
          theme.fg("accent", ` btw · ${title()} `),
          theme.fg("dim", " alt+m model · alt+t thinking "),
          inner,
        ),
        ...visible.map((line, index) => {
          if (maxScroll === 0) return row(line, content);
          const thumb = index >= thumbTop && index < thumbTop + thumbHeight;
          return row(
            line,
            content,
            theme.fg(thumb ? "scrollbarThumb" : "scrollbarTrack", thumb ? "┃" : "│"),
          );
        }),
        edge(
          "├",
          "┤",
          theme.fg(
            "dim",
            controls.status ? ` ${controls.status} ` : " alt+c copy latest · alt+l copy menu ",
          ),
          "",
          inner,
        ),
        ...draft.map((line) => row(line, content)),
        edge(
          "└",
          "┘",
          theme.fg(
            "dim",
            ` enter ask · shift+enter newline · esc close · ${multiline ? "pgup/dn" : "↑↓"} scroll `,
          ),
          theme.fg("dim", position),
          inner,
        ),
      ];
    },

    handleInput(data) {
      if (controls.handleInput(data)) return;
      if (keybindings.matches(data, "tui.select.cancel")) {
        onEscape();
        return;
      }
      if (!multiline && keybindings.matches(data, "tui.select.up")) scrollTo(scrollTop - 1);
      else if (!multiline && keybindings.matches(data, "tui.select.down")) scrollTo(scrollTop + 1);
      else if (keybindings.matches(data, "tui.select.pageUp")) scrollTo(scrollTop - page);
      else if (keybindings.matches(data, "tui.select.pageDown")) scrollTo(scrollTop + page);
      else {
        input.disableSubmit = state.busy;
        input.handleInput(data);
      }
      tui.requestRender();
    },

    handleMouse(event) {
      if (controls.menu) return { handled: true };
      if (event.type === "wheel") {
        scrollTo(scrollTop + (event.wheelDelta ?? 0));
        return { handled: true };
      }
      if (dragOffset != null) {
        if (event.type === "drag") {
          dragThumb(event.y, dragOffset);
          return { handled: true };
        }
        if (event.type === "release") {
          dragOffset = undefined;
          return { handled: true, render: false };
        }
      }
      if (
        event.type === "press" &&
        event.button === "left" &&
        event.x === event.width - 1 &&
        event.y >= 1 &&
        event.y <= page &&
        lineCount > page
      ) {
        const thumb = event.y - 1 >= thumbTop && event.y - 1 < thumbTop + thumbHeight;
        dragOffset = thumb ? event.y - 1 - thumbTop : Math.floor(thumbHeight / 2);
        if (!thumb) dragThumb(event.y, dragOffset);
        return { handled: true, capture: true };
      }
      return undefined;
    },

    invalidate() {
      answers = new WeakMap();
      pendingAnswer = new Markdown(pendingAnswerText, 0, 0, getMarkdownTheme());
      threadLines = undefined;
    },
  };
}
