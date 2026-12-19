import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";

import {
  GitWorktrees,
  worktreeDirectoryName,
  type GitWorktree,
  type PiExec,
} from "./git-worktrees.ts";
import { GitHubWorktreeSources, type GitHubWorktreeSourceKind } from "./github-worktrees.ts";
import { canOpenWorktreeInRex, openWorktreeInRex } from "./rex-worktrees.ts";

const COPY_PATH = "Copy worktree path";
const CREATE = "Create worktree…";
const CREATE_FROM_ISSUE = "Create from GitHub issue…";
const CREATE_FROM_PR = "Create from GitHub PR…";
const FETCH = "Fetch origin…";
const REFRESH = "Refresh list";
const CANCEL = "Cancel";
const OPEN_IN_REX = "Open Pi in a new Rex tab";
const REMOVE = "Remove worktree";
const REMOVE_WITH_BRANCH = "Remove worktree and try to delete its merged local branch";

/** Pi status-line key for long-running worktree steps. */
const WORKTREES_STATUS_KEY = "worktrees";

type WorktreeUI = ExtensionCommandContext["ui"];

function escapeWorktreeDisplayText(text: string): string {
  // Paths can contain line breaks or terminal control characters. Display them, never interpret them.
  return text.replace(/[\\\p{Cc}\p{Bidi_Control}]/gu, (character) => {
    if (character === "\\") return "\\\\";
    return `\\u{${character.codePointAt(0)?.toString(16)}}`;
  });
}

/** Show an error's message without the "Error: " prefix that String(error) adds. */
function worktreeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function worktreePickerLabel(worktree: GitWorktree): string {
  const flags = [
    worktree.current && "current",
    worktree.primary && "primary",
    worktree.locked && "locked",
    worktree.prunable && "missing",
    worktree.status,
  ]
    .filter(Boolean)
    .join(", ");
  const branch = worktree.branch ?? `detached ${worktree.head.slice(0, 12)}`;
  return escapeWorktreeDisplayText(`${branch} [${flags}]  ${worktree.path}`);
}

/** Suggested values for the create dialog, from a GitHub issue or pull request. */
type WorktreeCreationPrefill = {
  branch: string;
  label: string;
  fetchHead?: () => Promise<string>;
};

async function createWorktreeDialog(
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
  if (
    !(await ui.confirm(
      "Create worktree?",
      `${escapeWorktreeDisplayText(plan.path)}\n${escapeWorktreeDisplayText(checkout)}`,
    ))
  )
    return;
  await git.createWorktree(plan);
  ui.notify(
    `Created worktree at ${escapeWorktreeDisplayText(plan.path)}. This Pi session stays in its current directory.`,
    "info",
  );
}

async function createGitHubWorktreeDialog(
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

async function fetchOriginDialog(ui: WorktreeUI, git: GitWorktrees): Promise<void> {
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

/** What the worktree manager does after a checkout's action menu closes. */
type WorktreeManagerNext = "close" | "stay";

async function worktreeActionsDialog(
  ui: WorktreeUI,
  git: GitWorktrees,
  exec: PiExec,
  worktree: GitWorktree,
): Promise<WorktreeManagerNext> {
  const path = escapeWorktreeDisplayText(worktree.path);
  const actions = [CANCEL, COPY_PATH];
  if (canOpenWorktreeInRex() && worktree.status !== "unavailable") actions.push(OPEN_IN_REX);
  actions.push(REMOVE);
  const choice = await ui.select(`Checkout: ${path}`, actions);
  if (choice === COPY_PATH) {
    try {
      await copyToClipboard(worktree.path);
      ui.notify(`Copied worktree path: ${path}`, "info");
    } catch {
      ui.notify(`Could not copy the worktree path: ${path}`, "warning");
    }
    return "close";
  }
  if (choice === OPEN_IN_REX) {
    if (
      !(await git.listWorktrees()).some(
        (entry) => entry.path === worktree.path && entry.status !== "unavailable",
      )
    ) {
      throw new Error("This checkout is no longer available. Refresh the worktree list.");
    }
    await openWorktreeInRex(exec, worktree.path);
    ui.notify(`Opened a new Pi tab for ${path}.`, "info");
    return "close";
  }
  if (choice === REMOVE) await removeWorktreeDialog(ui, git, worktree);
  return "stay";
}

async function removeWorktreeDialog(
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

/** Register the interactive Git worktree manager without changing the Pi session directory. */
export default function piWorktreesExtension(pi: ExtensionAPI): void {
  let open = false;
  pi.registerCommand("worktrees", {
    description: "List, create, and remove Git worktrees or copy a checkout path",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/worktrees requires Pi's interactive terminal.", "error");
        return;
      }
      if (open) return;
      open = true;
      try {
        await ctx.waitForIdle();
        const exec: PiExec = (...args) => pi.exec(...args);
        const git = new GitWorktrees(exec, ctx.cwd);
        const sources = new GitHubWorktreeSources(exec, ctx.cwd);
        while (true) {
          let worktrees: GitWorktree[];
          try {
            worktrees = await git.listWorktrees();
          } catch (error) {
            ctx.ui.notify(escapeWorktreeDisplayText(worktreeErrorMessage(error)), "error");
            return;
          }
          const entries = new Map(
            worktrees.map((worktree) => [worktreePickerLabel(worktree), worktree]),
          );
          const choice = await ctx.ui.select("Worktrees: choose an action or a checkout", [
            CREATE,
            CREATE_FROM_ISSUE,
            CREATE_FROM_PR,
            FETCH,
            REFRESH,
            ...entries.keys(),
          ]);
          if (choice === undefined) return;
          try {
            if (choice === CREATE) await createWorktreeDialog(ctx.ui, git);
            else if (choice === CREATE_FROM_ISSUE || choice === CREATE_FROM_PR) {
              await createGitHubWorktreeDialog(
                ctx.ui,
                git,
                sources,
                choice === CREATE_FROM_ISSUE ? "issue" : "pr",
              );
            } else if (choice === FETCH) await fetchOriginDialog(ctx.ui, git);
            else {
              const worktree = entries.get(choice);
              if (
                worktree &&
                (await worktreeActionsDialog(ctx.ui, git, exec, worktree)) === "close"
              )
                return;
            }
          } catch (error) {
            ctx.ui.notify(escapeWorktreeDisplayText(worktreeErrorMessage(error)), "error");
          }
        }
      } finally {
        open = false;
      }
    },
  });
}
