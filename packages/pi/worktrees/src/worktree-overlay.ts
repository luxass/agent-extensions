import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  Input,
  isKeyRelease,
  matchesKey,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

import type { GitWorktree } from "./git-worktrees.ts";
import { canOpenWorktreeInRex } from "./rex-worktrees.ts";
import {
  escapeWorktreeDisplayText,
  type WorktreeList,
  worktreeBranchLabel,
  worktreeStatusLabel,
} from "./worktree-list.ts";

export type WorktreeAction =
  | { kind: "create" | "issue" | "pr" | "refresh" | "fetch" }
  | { kind: "actions" | "copy" | "open" | "remove"; worktree: GitWorktree };

function fit(text: string, width: number) {
  return truncateToWidth(text, width, "…", true);
}

export function showWorktreeOverlay(ui: ExtensionUIContext, list: WorktreeList) {
  const search = new Input();
  search.setValue(list.query);
  let editing = false;
  let pageSize = 1;
  const canLaunch = () => canOpenWorktreeInRex() && list.selected?.status !== "unavailable";

  return ui.custom<WorktreeAction | undefined>(
    (tui, theme, keys, done) => {
      function handleInput(data: string) {
        if (isKeyRelease(data)) return;
        if (keys.matches(data, "tui.select.cancel")) {
          if (!editing && !search.getValue()) return done(undefined);
          search.setValue("");
          list.filter("");
          editing = false;
        } else if (keys.matches(data, "tui.select.up")) list.move(-1);
        else if (keys.matches(data, "tui.select.down")) list.move(1);
        else if (keys.matches(data, "tui.select.pageUp")) list.move(-pageSize);
        else if (keys.matches(data, "tui.select.pageDown")) list.move(pageSize);
        else if (editing) {
          if (keys.matches(data, "tui.select.confirm")) editing = false;
          else {
            search.handleInput(data);
            list.filter(search.getValue());
          }
        } else if (matchesKey(data, "/")) editing = true;
        else if (matchesKey(data, "q")) return done(undefined);
        else if (matchesKey(data, "n")) return done({ kind: "create" });
        else if (matchesKey(data, "i")) return done({ kind: "issue" });
        else if (matchesKey(data, "p")) return done({ kind: "pr" });
        else if (matchesKey(data, "f")) return done({ kind: "fetch" });
        else if (matchesKey(data, "r")) return done({ kind: "refresh" });
        else if (list.selected) {
          const worktree = list.selected;
          if (keys.matches(data, "tui.select.confirm")) return done({ kind: "actions", worktree });
          if (matchesKey(data, "y")) return done({ kind: "copy", worktree });
          if (matchesKey(data, "o") && canLaunch()) return done({ kind: "open", worktree });
          if (matchesKey(data, "d")) return done({ kind: "remove", worktree });
        }
        tui.requestRender();
      }

      const overlay = {
        focused: false,
        handleInput,
        invalidate: () => search.invalidate(),
        render(width: number) {
          const inner = Math.max(1, width - 4);
          const border = (text: string) => theme.fg("border", text);
          const frame = (line: string) => `${border("│")} ${fit(line, inner)} ${border("│")}`;
          const rule = "─".repeat(Math.max(0, width - 2));
          const count = list.visible.length;
          const position = count ? `${list.index + 1}/${count}` : "0";
          const title = theme.fg("accent", theme.bold(`Worktrees  ${position}`));
          search.focused = this.focused && editing;
          const query = editing
            ? search.render(inner)[0]
            : search.getValue() || "Press / to filter by branch, path, or status";
          const lines = [border(`╭${rule}╮`), frame(title), frame(query ?? "")];
          pageSize = Math.max(1, Math.min(16, Math.floor(tui.terminal.rows * 0.85) - 8));
          const start = Math.max(
            0,
            Math.min(list.index - Math.floor(pageSize / 2), count - pageSize),
          );
          for (const tree of list.visible.slice(start, start + pageSize)) {
            const selected = tree === list.selected;
            const status = worktreeStatusLabel(tree);
            const nameWidth = Math.max(
              8,
              inner - Math.min(visibleWidth(status), Math.floor(inner * 0.55)) - 3,
            );
            const name = fit(worktreeBranchLabel(tree), nameWidth);
            const row = `${selected ? "› " : "  "}${name} ${status}`;
            lines.push(frame(selected ? theme.fg("accent", theme.bold(row)) : row));
          }
          if (!count)
            lines.push(
              frame(
                list.query ? "No matching checkouts" : "No checkouts yet. Press n to create one.",
              ),
            );
          const path = list.selected ? escapeWorktreeDisplayText(list.selected.path) : "";
          const hidden = visibleWidth(path) - inner;
          const shownPath = hidden > 0 ? "…" + sliceByColumn(path, hidden + 1, inner - 1) : path;
          lines.push(frame(theme.fg("muted", shownPath)), border(`├${rule}┤`));
          const hints = editing
            ? ["Enter Keep filter   Esc Clear   ↑↓ Move"]
            : [
                "n New   i Issue   p PR   f Fetch   r Refresh",
                `Enter Actions   y Copy   ${canLaunch() && list.selected ? "o Rex   " : ""}d Remove   Esc Back`,
              ];
          for (const hint of hints) lines.push(frame(theme.fg("dim", hint)));
          lines.push(border(`╰${rule}╯`));
          return lines.map((line) => truncateToWidth(line, width));
        },
      };
      return overlay;
    },
    {
      overlay: true,
      blocked: { kind: "question", message: "Choose a worktree or action" },
      overlayOptions: { anchor: "center", width: 94, maxHeight: "85%", margin: 1 },
    },
  );
}
