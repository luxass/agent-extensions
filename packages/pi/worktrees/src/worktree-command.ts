import {
  copyToClipboard,
  type ExtensionCommandContext,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";

import { GitWorktrees, type GitWorktree, type PiExec } from "./git-worktrees.ts";
import { GitHubWorktreeSources } from "./github-worktrees.ts";
import { canOpenWorktreeInRex, openWorktreeInRex } from "./rex-worktrees.ts";
import {
  createGitHubWorktreeDialog,
  createWorktreeDialog,
  fetchOriginDialog,
  removeWorktreeDialog,
} from "./worktree-dialogs.ts";
import { escapeWorktreeDisplayText, WorktreeList } from "./worktree-list.ts";
import { showWorktreeOverlay, type WorktreeAction } from "./worktree-overlay.ts";

async function chooseCheckoutAction(
  ui: ExtensionUIContext,
  worktree: GitWorktree,
): Promise<WorktreeAction | undefined> {
  const actions = new Map<string, WorktreeAction>();
  actions.set("Copy worktree path", { kind: "copy", worktree });
  if (canOpenWorktreeInRex() && worktree.status !== "unavailable") {
    actions.set("Open Pi in a new Rex tab", { kind: "open", worktree });
  }
  actions.set("Remove worktree", { kind: "remove", worktree });
  const choice = await ui.select(`Checkout: ${escapeWorktreeDisplayText(worktree.path)}`, [
    "Cancel",
    ...actions.keys(),
  ]);
  return choice ? actions.get(choice) : undefined;
}

function reportWorktreeError(ui: ExtensionUIContext, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  ui.notify(escapeWorktreeDisplayText(message), "error");
}

export async function runWorktreeManager(ctx: ExtensionCommandContext, exec: PiExec) {
  const { ui, cwd } = ctx;
  const git = new GitWorktrees(exec, cwd);
  const sources = new GitHubWorktreeSources(exec, cwd);
  const list = new WorktreeList();
  while (true) {
    const worktrees = await git.listWorktrees().catch((error) => reportWorktreeError(ui, error));
    if (!worktrees) return;
    list.refresh(worktrees);
    const selection = await showWorktreeOverlay(ui, list, git, worktrees);
    if (!selection) return;
    if (selection.kind === "refresh") continue;
    try {
      const action =
        selection.kind === "actions"
          ? await chooseCheckoutAction(ui, selection.worktree)
          : selection;
      if (!action) continue;
      switch (action.kind) {
        case "create":
          await createWorktreeDialog(ui, git);
          break;
        case "issue":
        case "pr":
          await createGitHubWorktreeDialog(ui, git, sources, action.kind);
          break;
        case "fetch":
          await fetchOriginDialog(ui, git);
          break;
        case "remove":
          await removeWorktreeDialog(ui, git, await git.recheckWorktree(action.worktree));
          break;
        case "copy": {
          const path = escapeWorktreeDisplayText(action.worktree.path);
          try {
            await copyToClipboard(action.worktree.path);
            ui.notify(`Copied worktree path: ${path}`, "info");
          } catch {
            ui.notify(`Could not copy the worktree path: ${path}`, "warning");
          }
          return;
        }
        case "open": {
          const { path } = action.worktree;
          const current = await git.recheckWorktree(action.worktree);
          if (current.status === "unavailable") {
            throw new Error("This checkout is no longer available. Refresh the worktree list.");
          }
          await openWorktreeInRex(exec, path);
          ui.notify(`Opened a new Pi tab for ${escapeWorktreeDisplayText(path)}.`, "info");
          return;
        }
      }
    } catch (error) {
      reportWorktreeError(ui, error);
    }
  }
}
