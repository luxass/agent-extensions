import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { type GitWorktrees, worktreeDirectoryName, type GitWorktree } from "./git-worktrees.ts";
import type { GitHubWorktreeSources, GitHubWorktreeSourceKind } from "./github-worktrees.ts";
import { escapeWorktreeDisplayText } from "./worktree-list.ts";

const CANCEL = "Cancel";
const REMOVE = "Remove worktree";
const REMOVE_WITH_BRANCH = "Remove worktree and try to delete its merged local branch";
const WORKTREES_STATUS_KEY = "worktrees";

type WorktreeUI = ExtensionCommandContext["ui"];

/** Suggested values for the create dialog, from a GitHub issue or pull request. */
type WorktreeCreationPrefill = {
  branch: string;
  label: string;
  fetchHead?: () => Promise<string>;
};

export async function createWorktreeDialog(
  ui: WorktreeUI,
  git: GitWorktrees,
  source?: WorktreeCreationPrefill,
): Promise<void> {
  const enteredBranch = await ui.input(
    source
      ? `Branch for ${escapeWorktreeDisplayText(source.label)} (blank uses suggestion)`
      : "Branch for the new worktree",
    source?.branch ?? "feature/topic",
  );
  if (enteredBranch === undefined) return;
  const branch = enteredBranch.trim() || source?.branch;
  if (!branch) return;
  const suggested = worktreeDirectoryName(branch);
  const directory = await ui.input("Worktree folder name", suggested);
  if (directory === undefined) return;
  let base: string;
  if (source?.fetchHead) {
    if (!(await ui.confirm("Fetch pull request head?", escapeWorktreeDisplayText(source.label))))
      return;
    base = await source.fetchHead();
  } else {
    const enteredBase = await ui.input(
      "Base revision for a new branch",
      "Leave blank to use the default branch",
    );
    if (enteredBase === undefined) return;
    base = enteredBase.trim();
  }
  const plan = await git.planWorktreeCreation({
    branch,
    directory: directory.trim() || suggested,
    base,
  });
  if (source?.fetchHead && plan.kind === "existing") {
    throw new Error(
      "That local branch already exists. Choose a new branch for the pull request worktree.",
    );
  }
  const checkout =
    plan.kind === "existing"
      ? `Check out existing branch ${branch}.`
      : `Create ${branch} from ${plan.base} (${plan.commit.slice(0, 12)}).`;
  const details = [plan.path, checkout];
  if (git.creator) details.push(`Run creator: ${git.creator}`);
  const confirmed = await ui.confirm(
    "Create worktree?",
    details.map(escapeWorktreeDisplayText).join("\n"),
  );
  if (!confirmed) return;
  await git.createWorktree(plan);
  ui.notify(
    `Created worktree at ${escapeWorktreeDisplayText(plan.path)}. This Pi session stays in its current directory.`,
    "info",
  );
}

export async function createGitHubWorktreeDialog(
  ui: WorktreeUI,
  git: GitWorktrees,
  sources: GitHubWorktreeSources,
  kind: GitHubWorktreeSourceKind,
): Promise<void> {
  const number = await ui.input(
    kind === "issue" ? "GitHub issue number in origin" : "GitHub pull request number in origin",
    "123",
  );
  if (number === undefined) return;
  ui.setStatus(WORKTREES_STATUS_KEY, `Worktrees: looking up GitHub ${kind}`);
  const source = await sources
    .viewGitHubWorktreeSource(kind, number)
    .finally(() => ui.setStatus(WORKTREES_STATUS_KEY, undefined));
  await createWorktreeDialog(ui, git, {
    branch: source.branch,
    label: `${source.repository} #${source.number}: ${source.title}`,
    fetchHead:
      source.kind === "pr"
        ? () => {
            ui.setStatus(WORKTREES_STATUS_KEY, `Worktrees: fetching PR #${source.number}`);
            return sources
              .fetchGitHubPullRequestHead(source)
              .finally(() => ui.setStatus(WORKTREES_STATUS_KEY, undefined));
          }
        : undefined,
  });
}

export async function fetchOriginDialog(ui: WorktreeUI, git: GitWorktrees): Promise<void> {
  if (
    !(await ui.confirm(
      "Fetch origin?",
      "Update origin's refs and prune stale remote-tracking refs.",
    ))
  )
    return;
  ui.setStatus(WORKTREES_STATUS_KEY, "Worktrees: fetching origin");
  try {
    await git.fetchOriginRefs();
    ui.notify("Fetched origin.", "info");
  } finally {
    ui.setStatus(WORKTREES_STATUS_KEY, undefined);
  }
}

export async function removeWorktreeDialog(
  ui: WorktreeUI,
  git: GitWorktrees,
  worktree: GitWorktree,
): Promise<void> {
  const blocked = git.worktreeRemovalBlocker(worktree);
  if (blocked) {
    ui.notify(blocked, "warning");
    return;
  }
  const path = escapeWorktreeDisplayText(worktree.path);
  const choices = worktree.branch ? [CANCEL, REMOVE, REMOVE_WITH_BRANCH] : [CANCEL, REMOVE];
  const choice = await ui.select(`Remove ${path}?`, choices);
  if (choice !== REMOVE && choice !== REMOVE_WITH_BRANCH) return;
  const deleteBranch = choice === REMOVE_WITH_BRANCH;
  const detail = deleteBranch
    ? `Try to delete local branch ${worktree.branch} with git branch -d.`
    : "Keep all local branches.";
  // Pi's confirm dialog puts Yes first. Put Cancel first for deletion.
  if (
    (await ui.select(`Confirm removal of ${path}\n${escapeWorktreeDisplayText(detail)}`, [
      CANCEL,
      REMOVE,
    ])) !== REMOVE
  )
    return;
  const warning = await git.removeWorktree(worktree, { deleteBranch });
  ui.notify(`Removed worktree at ${path}.`, "info");
  if (warning) ui.notify(escapeWorktreeDisplayText(warning), "warning");
}
