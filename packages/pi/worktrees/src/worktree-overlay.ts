import { basename } from "node:path";

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  Input,
  isKeyRelease,
  matchesKey,
  wrapTextWithAnsi,
  truncateToWidth,
} from "@earendil-works/pi-tui";

import type { GitWorktree, GitWorktrees } from "./git-worktrees.ts";
import { canOpenWorktreeInRex } from "./rex-worktrees.ts";
import {
  escapeWorktreeDisplayText,
  type WorktreeList,
  worktreeBranchLabel,
} from "./worktree-list.ts";

export type WorktreeAction =
  | { kind: "create" | "issue" | "pr" | "refresh" | "fetch" }
  | { kind: "actions" | "copy" | "open" | "remove"; worktree: GitWorktree };

function fit(text: string, width: number) {
  return truncateToWidth(text, width, "…", true);
}

function statusBadge(theme: Theme, tree: GitWorktree): string {
  if (tree.prunable) return theme.fg("warning", "missing");
  if (tree.locked) return theme.fg("warning", "locked");
  if (tree.status === "loading") return theme.fg("dim", "checking…");
  if (tree.status === "unavailable") return theme.fg("error", "unavailable");
  if (tree.status === "clean") return theme.fg("success", "clean");
  if (!tree.changes) return theme.fg("warning", "changed");
  const changed = tree.changes.total - tree.changes.ignored;
  return changed
    ? theme.fg("warning", `${changed} changed`)
    : theme.fg("muted", `${tree.changes.ignored} ignored`);
}

function checkoutDetails(theme: Theme, tree: GitWorktree, width: number) {
  const muted = (label: string) => theme.fg("muted", label);
  const lines = [
    theme.bold(worktreeBranchLabel(tree)),
    muted("HEAD  ") +
      tree.head.slice(0, 12) +
      (tree.primary ? muted("  primary") : "") +
      (tree.current ? muted("  current") : ""),
  ];
  const reason = tree.pruneReason ?? tree.lockReason;
  if (reason)
    lines.push(...wrapTextWithAnsi(theme.fg("warning", escapeWorktreeDisplayText(reason)), width));
  const counts = tree.changes;
  if (counts?.total) {
    const labels = [
      theme.fg("success", `${counts.staged} staged`),
      theme.fg("warning", `${counts.modified} modified`),
      theme.fg("accent", `${counts.untracked} untracked`),
      muted(`${counts.ignored} ignored`),
    ];
    lines.push(...wrapTextWithAnsi(labels.join("  "), width));
  } else lines.push(tree.status === "clean" ? theme.fg("success", "Clean") : muted(tree.status));
  lines.push(muted("Path"), ...wrapTextWithAnsi(escapeWorktreeDisplayText(tree.path), width));
  return lines;
}

export function showWorktreeOverlay(
  ui: ExtensionUIContext,
  list: WorktreeList,
  git: GitWorktrees,
  trees: GitWorktree[],
) {
  const controller = new AbortController();
  const repo = escapeWorktreeDisplayText(basename(trees.find((tree) => tree.primary)?.path ?? ""));
  const search = new Input();
  search.setValue(list.query);
  let editing = false;
  let pageSize = 1;
  const canLaunch = () => canOpenWorktreeInRex() && list.selected?.status !== "unavailable";

  return ui
    .custom<WorktreeAction | undefined>(
      (tui, theme, keys, done) => {
        void git.loadWorktreeStatuses(trees, controller.signal, (tree) => {
          list.updateStatus(tree);
          tui.requestRender();
        });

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
            if (keys.matches(data, "tui.select.confirm"))
              return done({ kind: "actions", worktree });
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
            const title =
              theme.fg("accent", theme.bold("Worktrees")) + theme.fg("muted", `  ${repo}`);
            search.focused = this.focused && editing;
            const query = editing
              ? search.render(inner)[0]
              : theme.fg("accent", "/ ") +
                (escapeWorktreeDisplayText(list.query) ||
                  theme.fg("dim", "Filter by branch, path, or status"));
            const lines = [
              border(`╭${rule}╮`),
              frame(fit(title, Math.max(1, inner - position.length)) + position),
              frame(query ?? ""),
              border(`├${rule}┤`),
            ];
            const wide = inner >= 76;
            const left = wide ? Math.floor(inner * 0.53) : inner;
            const right = wide ? inner - left - 3 : inner;
            const details = list.selected ? checkoutDetails(theme, list.selected, right) : [];
            const available = Math.max(1, Math.floor(tui.terminal.rows * 0.85) - 8);
            const detailRows = wide ? 0 : Math.min(details.length + 1, Math.max(0, available - 2));
            pageSize = Math.min(16, available - detailRows);
            const start = Math.max(
              0,
              Math.min(list.index - Math.floor(pageSize / 2), count - pageSize),
            );
            const rows = list.visible.slice(start, start + pageSize).map((tree) => {
              const selected = tree === list.selected;
              const marker = (selected ? "› " : "  ") + (tree.current ? "● " : "  ");
              const label = fit(marker + worktreeBranchLabel(tree), Math.max(1, left - 15));
              return (
                (selected ? theme.fg("accent", theme.bold(label)) : label) +
                " " +
                statusBadge(theme, tree)
              );
            });
            if (!count)
              rows.push(
                list.query ? "No matching checkouts" : "No checkouts yet. Press n to create one.",
              );
            if (wide) {
              const height = Math.min(available, Math.max(7, rows.length, details.length));
              for (let index = 0; index < height; index++) {
                lines.push(
                  frame(fit(rows[index] ?? "", left) + border(" │ ") + (details[index] ?? "")),
                );
              }
            } else {
              for (const row of rows) lines.push(frame(row));
              if (detailRows > 1) {
                lines.push(border(`├${rule}┤`));
                for (const line of details.slice(0, detailRows - 1)) lines.push(frame(line));
              }
            }
            lines.push(border(`├${rule}┤`));
            const rex = canLaunch() && list.selected;
            const hints = editing
              ? ["Enter Keep filter   Esc Clear   ↑↓ Move"]
              : inner < 54
                ? [
                    "n New  i Issue  p PR  f Fetch  r Refresh",
                    `↵ Menu  y Copy  ${rex ? "o Rex  " : ""}d Remove  q Quit`,
                  ]
                : [
                    "n New   i Issue   p PR   f Fetch   r Refresh",
                    `Enter Actions   y Copy   ${rex ? "o Rex   " : ""}d Remove   Esc Back`,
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
        overlayOptions: { anchor: "center", width: "92%", maxHeight: "85%", margin: 1 },
      },
    )
    .finally(() => controller.abort());
}
