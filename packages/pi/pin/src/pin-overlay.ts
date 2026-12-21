import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  type Input,
  Markdown,
  isKeyRelease,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type KeybindingsManager,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  messageBrowserInput,
  editMessageQuery,
  messageBrowserAction,
  messagePaneLayout,
  messageColumns,
} from "@luxass/message-browser";
import { cleanForClipboard } from "@luxass/message-browser/display";

import { PinList, type SavePin } from "./pin-list.ts";
import { pinAge, pinTitle, pinDisplayText, type PinMessage } from "./pin-messages.ts";

interface PinOverlayOptions {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  messages: PinMessage[];
  pinnedOnly: boolean;
  initialId?: string;
  save: SavePin;
  copy: (text: string) => Promise<void>;
  done: () => void;
}

function fit(text: string, width: number) {
  return truncateToWidth(text, width, "…", true);
}

function singleLine(text: string) {
  return pinDisplayText(text).replace(/\s+/g, " ").trim();
}

export function createPinOverlay({
  tui,
  theme,
  keybindings,
  messages,
  pinnedOnly,
  initialId,
  save,
  copy,
  done,
}: PinOverlayOptions): Component & Focusable & { dispose(): void } {
  const list = new PinList(messages, pinnedOnly, initialId);
  const input = messageBrowserInput();
  let label: Input | undefined;
  let copyRequest = 0;
  const border = (text: string) => theme.fg("border", text);
  const accent = (text: string) => theme.fg("accent", theme.bold(text));
  const muted = (text: string) => theme.fg("muted", text);
  let expanded = Boolean(initialId);
  let page = 1;
  let offset = 0;
  let maxOffset = 0;
  let preview: { id: string; width: number; lines: readonly string[] } | undefined;
  let feedback = "";
  let listRows = 1;
  let listWidth = 0;
  let start = 0;

  function roleText(message: PinMessage, width: number) {
    const color = message.isTool ? "muted" : message.role === "user" ? "accent" : "success";
    return theme.fg(color, fit(singleLine(message.role), width));
  }

  async function copyMessage(message: PinMessage) {
    const request = ++copyRequest;
    let result: string;
    try {
      await copy(cleanForClipboard(message.text));
      result = "Copied";
    } catch {
      result = "Copy failed";
    }
    if (request === copyRequest) {
      feedback = result;
      tui.requestRender();
    }
  }

  function renderPreview(message: PinMessage, width: number, height: number) {
    if (preview?.id !== message.id || preview.width !== width) {
      const markdown = new Markdown(pinDisplayText(message.text), 0, 0, getMarkdownTheme());
      preview = { id: message.id, width, lines: markdown.render(width) };
    }
    page = Math.max(1, height - 1);
    maxOffset = Math.max(0, preview.lines.length - page);
    offset = Math.min(offset, maxOffset);
    const progress = maxOffset ? `  ${offset + 1}–${offset + page}/${preview.lines.length}` : "";
    const title = `${message.pinned ? "★ " : ""}${singleLine(message.role)} · ${singleLine(message.id)}`;
    const date = pinAge(message.timestamp);
    const heading = accent(title) + muted(progress) + theme.fg("dim", `  ${date}`);
    return [heading, ...preview.lines.slice(offset, offset + page)];
  }

  function renderRows() {
    start = Math.max(
      0,
      Math.min(list.index - Math.floor(listRows / 2), list.visible.length - listRows),
    );
    return list.visible.slice(start, start + listRows).map((message) => {
      const selected = message === list.selected;
      const marker = message.pinned ? theme.fg("warning", "★ ") : "  ";
      const role = roleText(message, listWidth < 30 ? 6 : 9);
      const title = pinTitle(message);
      return (
        (selected ? accent("› ") : "  ") + marker + role + " " + (selected ? accent(title) : title)
      );
    });
  }

  function renderBody(width: number, height: number) {
    const selected = list.selected;
    const layout = messagePaneLayout(width, 33);
    listWidth = layout.listWidth;
    const capacity = layout.split ? height : Math.max(1, Math.floor((height - 1) * 0.4));
    listRows = expanded ? 0 : Math.min(list.visible.length, capacity);
    if (!selected) {
      if (list.pinnedOnly && !list.pinCount)
        return [accent("No pins yet"), muted("Tab → Chat · Ctrl+P to pin")];
      return [
        muted(
          messages.length
            ? "No matches · Esc clears the search"
            : "No messages in this session yet",
        ),
      ];
    }
    if (expanded) return renderPreview(selected, width, height);
    const rows = renderRows();
    if (layout.split) {
      const lines = renderPreview(selected, layout.previewWidth, height);
      return messageColumns(rows, lines, layout, border(" │ "), height);
    }
    return [
      ...rows,
      border("─".repeat(width)),
      ...renderPreview(selected, width, height - listRows - 1),
    ];
  }

  function scroll(delta: number) {
    offset = Math.max(0, Math.min(maxOffset, offset + delta));
  }

  function move(delta: number) {
    list.move(delta);
    offset = 0;
  }

  return {
    focused: false,
    render(width) {
      const maxHeight = Math.floor(tui.terminal.rows * 0.85);
      const height = expanded
        ? maxHeight
        : Math.min(maxHeight, Math.max(20, list.visible.length + 14));
      if (width < 24 || height < 12) return [truncateToWidth("Resize · Esc closes", width)];
      const inner = width - 4;
      const rule = "─".repeat(width - 2);
      const frame = (line: string) => border("│ ") + fit(line, inner) + border(" │");
      const pins = `Pins ${list.pinCount}`;
      const all = list.includeTools
        ? `All messages ${messages.length}`
        : `Chat ${list.conversationCount}`;
      const tabs =
        (list.pinnedOnly ? accent("● " + pins) : muted(pins)) +
        "   " +
        (list.pinnedOnly ? muted(all) : accent("● " + all));
      const position = list.visible.length ? `${list.index + 1}/${list.visible.length}` : "0";
      input.focused = this.focused && !expanded && !label;
      if (label) label.focused = this.focused;
      const search = input.getValue()
        ? input.render(inner)[0]
        : muted("Type to search messages, labels or IDs");
      const header = label
        ? accent(list.selected?.pinned ? "Edit label" : "Pin with label")
        : expanded
          ? accent("Preview")
          : tabs;
      const bodyHeight = height - 8;
      const body = renderBody(inner, bodyHeight);
      while (body.length < bodyHeight) body.push("");
      const action = list.selected?.pinned ? "Unpin" : "Pin";
      const hints = label
        ? "Enter Save   Esc Cancel"
        : expanded
          ? "↑↓ Scroll   Esc Back"
          : inner < 36
            ? "Tab Switch  ↵ Expand"
            : "Tab Switch   ↑↓ Move   ↵ Expand";
      const tools =
        list.pinnedOnly || expanded || messages.length === list.conversationCount
          ? ""
          : `  ^O ${list.includeTools ? "Hide" : "Show"} tools`;
      const footer = list.selected ? `Alt+P ${action}  ^R Label  ^X Copy` : "";
      const prompt = expanded ? muted(singleLine(list.selected?.label ?? "Read only")) : search;
      return [
        border(`╭${rule}╮`),
        frame(fit(header, inner - visibleWidth(position)) + muted(position)),
        frame((label ? label.render(inner)[0] : prompt) ?? ""),
        border(`├${rule}┤`),
        ...body.slice(0, bodyHeight).map(frame),
        border(`├${rule}┤`),
        frame(
          muted(hints) +
            (!expanded && !label && inner >= 46
              ? muted(input.getValue() ? "   Esc Clear" : "   Esc Close")
              : ""),
        ),
        frame(
          feedback
            ? accent(feedback)
            : label
              ? muted("Empty label restores the message title")
              : muted(footer + tools + (maxOffset && inner >= 56 ? "  PgUp/Dn Scroll" : "")),
        ),
        border(`╰${rule}╯`),
      ];
    },
    handleInput(data) {
      if (isKeyRelease(data)) return;
      copyRequest++;
      feedback = "";
      const action = messageBrowserAction(data);
      const matches = (key: Parameters<KeybindingsManager["matches"]>[1]) =>
        keybindings.matches(data, key);
      if (label) {
        if (matches("tui.select.cancel")) label = undefined;
        else if (matches("tui.select.confirm")) {
          try {
            const previous = list.selected;
            list.label(singleLine(label.getValue()), save);
            label = undefined;
            feedback = "Saved";
            if (previous !== list.selected) offset = 0;
            if (!list.selected) expanded = false;
          } catch {
            feedback = "Could not save label";
          }
        } else label.handleInput(data);
      } else if (matchesKey(data, "ctrl+r") && list.selected) {
        label = messageBrowserInput(singleLine(list.selected.label ?? ""));
      } else if ((action === "copy" || matches("app.message.copy")) && list.selected) {
        void copyMessage(list.selected);
      } else if (matchesKey(data, "ctrl+o") && !list.pinnedOnly && !expanded) {
        list.toggleTools();
        offset = 0;
      } else if (matches("tui.select.cancel")) {
        if (expanded) expanded = false;
        else if (input.getValue()) {
          input.setValue("");
          list.filter("");
          offset = 0;
        } else return done();
      } else if (data === "\x1bp" || matchesKey(data, "alt+p") || matchesKey(data, "ctrl+p")) {
        const previous = list.selected;
        if (previous) {
          try {
            list.toggle(save);
            feedback = previous.pinned ? "Pinned" : "Unpinned";
            if (previous !== list.selected) offset = 0;
            if (!list.selected) expanded = false;
          } catch {
            feedback = "Could not save pin";
          }
        }
      } else if (matchesKey(data, "tab")) {
        list.switchTab();
        expanded = false;
        offset = 0;
      } else if (matches("tui.select.pageUp")) scroll(-page);
      else if (matches("tui.select.pageDown")) scroll(page);
      else if (
        action === "up" ||
        action === "down" ||
        matches("tui.select.up") ||
        matches("tui.select.down")
      ) {
        const delta = action === "up" || matches("tui.select.up") ? -1 : 1;
        if (expanded) scroll(delta);
        else move(delta);
      } else if (expanded) {
        if (matchesKey(data, "home")) offset = 0;
        if (matchesKey(data, "end")) offset = maxOffset;
      } else if (matches("tui.select.confirm")) expanded = Boolean(list.selected);
      else {
        const query = editMessageQuery(input, data);
        if (query !== undefined) {
          list.filter(query);
          offset = 0;
        }
      }
      tui.requestRender();
    },
    handleMouse(event) {
      if (label) return { handled: true };
      const row = event.y - 4;
      const inList = !expanded && row >= 0 && row < listRows && event.x < listWidth + 2;
      if (event.type === "wheel") {
        if (inList) move(event.wheelDelta ?? 0);
        else scroll(event.wheelDelta ?? 0);
      } else if (inList && event.type === "click" && list.visible[start + row]) {
        move(start + row - list.index);
      } else return undefined;
      tui.requestRender();
      return { handled: true };
    },
    dispose() {
      copyRequest++;
    },
    invalidate() {
      label?.invalidate();
      preview = undefined;
      input.invalidate();
    },
  };
}
