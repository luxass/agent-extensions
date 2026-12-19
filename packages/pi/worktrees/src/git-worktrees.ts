import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  gitFailureDetail,
  gitOutputLine,
  WorktreeCreation,
  type WorktreeCreationInput,
  type WorktreeCreationPlan,
} from "./worktree-creation.ts";

export { worktreeDirectoryName, type WorktreeCreationPlan } from "./worktree-creation.ts";

/** Pi's command runner, passed in so tests can stub Git, gh, and Rex. */
export type PiExec = ExtensionAPI["exec"];

/** A checkout from Git's inventory, with its local file status. */
export type GitWorktree = {
  path: string;
  head: string;
  branch?: string;
  primary: boolean;
  current: boolean;
  locked: boolean;
  prunable: boolean;
  status: "clean" | "changed" | "unavailable";
};

export type WorktreeInventoryEntry = Omit<GitWorktree, "current" | "status"> & { bare: boolean };

function parseWorktreeInventory(output: string): WorktreeInventoryEntry[] {
  // NUL separates fields; an empty field ends each record. Paths can contain newlines.
  return output
    .split("\0\0")
    .filter(Boolean)
    .map((record, index) => {
      const [location, ...fields] = record.split("\0");
      const path = location?.startsWith("worktree ") ? location.slice(9) : "";
      const bare = fields.includes("bare");
      const head = fields.find((field) => field.startsWith("HEAD "))?.slice(5) ?? "";
      if (!isAbsolute(path) || (!bare && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head))) {
        throw new Error("Git returned an invalid worktree list.");
      }
      return {
        path,
        head,
        branch: fields
          .find((field) => field.startsWith("branch refs/heads/"))
          ?.slice("branch refs/heads/".length),
        primary: index === 0,
        bare,
        locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
      };
    });
}

function isInsideWorktree(path: string, cwd: string): boolean {
  const suffix = relative(path, cwd);
  return suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

/** Run Git from the Pi session's directory without changing the process directory. */
export class GitWorktrees {
  private readonly exec: PiExec;
  private readonly cwd: string;
  private readonly creation: WorktreeCreation;
  readonly creator: string | undefined;

  constructor(
    exec: PiExec,
    cwd: string,
    directoryOverride = process.env.WT_DIR,
    creator = process.env.PI_WORKTREE_CREATOR,
  ) {
    this.exec = exec;
    this.cwd = cwd;
    this.creator = creator || undefined;
    this.creation = new WorktreeCreation(exec, cwd, directoryOverride);
  }

  private git(args: string[], cwd = this.cwd) {
    return this.exec("git", args, { cwd });
  }

  private async getWorktreeInventory(): Promise<WorktreeInventoryEntry[]> {
    const result = await this.git(["worktree", "list", "--porcelain", "-z"]);
    if (result.code !== 0)
      throw new Error("Cannot list worktrees. Open Pi in an accessible Git repository.");
    return parseWorktreeInventory(result.stdout);
  }

  private async inspectWorktree(entry: WorktreeInventoryEntry, cwd: string): Promise<GitWorktree> {
    const path = await realpath(entry.path).catch(() => undefined);
    const current =
      isInsideWorktree(entry.path, cwd) || (path !== undefined && isInsideWorktree(path, cwd));
    let status: GitWorktree["status"] = "unavailable";
    if (path !== undefined && !entry.prunable) {
      const top = await this.git(["rev-parse", "--show-toplevel"], path);
      if (top.code === 0 && (await realpath(gitOutputLine(top)).catch(() => undefined)) === path) {
        // Git's non-forced remove can still delete ignored files. Treat them as changes too.
        const result = await this.git(
          [
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
            "--ignored=matching",
            "--ignore-submodules=none",
          ],
          path,
        );
        if (result.code === 0) status = result.stdout ? "changed" : "clean";
      }
    }
    return { ...entry, current, status };
  }

  /** List the primary and linked checkouts, including locked and missing entries. */
  async listWorktrees(): Promise<GitWorktree[]> {
    const cwd = await realpath(this.cwd);
    const worktrees: GitWorktree[] = [];
    for (const entry of await this.getWorktreeInventory()) {
      if (!entry.bare) worktrees.push(await this.inspectWorktree(entry, cwd));
    }
    return worktrees;
  }

  /** Refresh origin's remote-tracking refs without changing the checked-out branch. */
  async fetchOriginRefs(): Promise<void> {
    if ((await this.git(["remote", "get-url", "origin"])).code !== 0) {
      throw new Error("Cannot fetch origin: this repository has no origin remote.");
    }
    const result = await this.exec("git", ["fetch", "--prune", "origin"], {
      cwd: this.cwd,
      timeout: 120_000,
    });
    // Git's fetch output can include a remote URL with credentials.
    if (result.code !== 0)
      throw new Error(
        `Cannot fetch origin (Git exit ${result.code}). Run git fetch in your shell for details.`,
      );
  }

  /** Validate the destination and resolve the base commit before the user confirms creation. */
  planWorktreeCreation(input: WorktreeCreationInput): Promise<WorktreeCreationPlan> {
    return this.creation.plan(input);
  }

  /** Create the confirmed checkout, refusing to use a destination that already exists. */
  createWorktree(plan: WorktreeCreationPlan): Promise<void> {
    return this.creation.create(plan, this.creator, () => this.getWorktreeInventory());
  }

  /** Return why a checkout cannot be removed, before asking the user to confirm. */
  worktreeRemovalBlocker(worktree: GitWorktree): string | undefined {
    if (worktree.current) return "Cannot remove the current Pi worktree.";
    if (worktree.primary) return "Cannot remove the primary checkout.";
    if (worktree.locked) return "Cannot remove a locked worktree.";
    if (worktree.status === "unavailable")
      return "Cannot remove a worktree whose status is unavailable.";
    if (worktree.status === "changed")
      return "Cannot remove a worktree with changed, untracked, or ignored files.";
    return undefined;
  }

  /** Recheck the selected checkout after confirmation and never force Git to remove it. */
  async removeWorktree(
    selected: GitWorktree,
    { deleteBranch }: { deleteBranch: boolean },
  ): Promise<string | undefined> {
    const entry = (await this.getWorktreeInventory()).find(
      (worktree) => worktree.path === selected.path,
    );
    if (!entry || entry.bare || entry.branch !== selected.branch || entry.head !== selected.head) {
      throw new Error("Worktree changed since selection. Select it again before removing it.");
    }
    const target = await this.inspectWorktree(entry, await realpath(this.cwd));
    const blocked = this.worktreeRemovalBlocker(target);
    if (blocked) throw new Error(blocked);
    if (!target.branch) {
      const refs = await this.git([
        "for-each-ref",
        "--count=1",
        `--contains=${target.head}`,
        "--format=%(refname)",
        "refs/heads/",
        "refs/remotes/",
        "refs/tags/",
      ]);
      if (refs.code !== 0 || !refs.stdout) {
        throw new Error(
          "Cannot remove this detached worktree. Save its commit on a branch or tag first.",
        );
      }
    }
    const result = await this.git(["worktree", "remove", "--", target.path]);
    if (result.code !== 0) throw new Error(`Cannot remove worktree: ${gitFailureDetail(result)}`);
    if (deleteBranch && target.branch) {
      try {
        const cleanup = await this.git(["branch", "-d", "--", target.branch]);
        if (cleanup.code !== 0) {
          return `Kept local branch after worktree removal: ${target.branch}: ${cleanup.stderr.split("\n")[0] || `Git exit ${cleanup.code}`}`;
        }
      } catch {
        return `Kept local branch after worktree removal: ${target.branch}: Git could not run.`;
      }
    }
    return undefined;
  }
}
