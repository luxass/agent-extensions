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
  lockReason?: string;
  pruneReason?: string;
  status: "loading" | "clean" | "changed" | "unavailable";
  changes?: WorktreeChanges;
};

type WorktreeChanges = {
  total: number;
  staged: number;
  modified: number;
  untracked: number;
  ignored: number;
};

/** Count porcelain v1 -z records, not paths: a rename has two paths and MM is one file. */
export function parseWorktreeChanges(output: string): WorktreeChanges | undefined {
  const changes = { total: 0, staged: 0, modified: 0, untracked: 0, ignored: 0 };
  const records = output.split("\0");
  if (records.pop() !== "") return undefined;
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record || record.length < 4 || record[2] !== " ") return undefined;
    const code = record.slice(0, 2);
    changes.total++;
    if (code === "??") changes.untracked++;
    else if (code === "!!") changes.ignored++;
    else if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(code)) changes.modified++;
    else {
      if (!/^[ MADRCT][ MADRCT]$/.test(code) || code === "  ") return undefined;
      if (code[0] !== " ") changes.staged++;
      if (code[1] !== " ") changes.modified++;
      if (/[RC]/.test(code) && !records[++index]) return undefined;
    }
  }
  return changes;
}

export type WorktreeInventoryEntry = Omit<GitWorktree, "current" | "status" | "changes"> & {
  bare: boolean;
};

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
        lockReason: fields.find((field) => field.startsWith("locked "))?.slice(7),
        pruneReason: fields.find((field) => field.startsWith("prunable "))?.slice(9),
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
    if (result.code !== 0 || result.killed || result.truncated)
      throw new Error("Cannot list worktrees. Open Pi in an accessible Git repository.");
    return parseWorktreeInventory(result.stdout);
  }

  private async checkoutFromEntry(
    entry: WorktreeInventoryEntry,
    cwd: string,
  ): Promise<GitWorktree> {
    const path = await realpath(entry.path).catch(() => undefined);
    return {
      ...entry,
      current:
        isInsideWorktree(entry.path, cwd) || (path !== undefined && isInsideWorktree(path, cwd)),
      status: !path || entry.prunable ? "unavailable" : "loading",
    };
  }

  /** Return the inventory before starting any per-checkout Git commands. */
  async listWorktrees(): Promise<GitWorktree[]> {
    const cwd = await realpath(this.cwd);
    const entries = await this.getWorktreeInventory();
    return Promise.all(
      entries.filter((entry) => !entry.bare).map((entry) => this.checkoutFromEntry(entry, cwd)),
    );
  }

  private async inspectWorktree(tree: GitWorktree, signal?: AbortSignal): Promise<GitWorktree> {
    const path = await realpath(tree.path).catch(() => undefined);
    const unavailable = { ...tree, status: "unavailable" as const };
    if (!path || tree.prunable || signal?.aborted) return unavailable;
    const options = { cwd: path, signal };
    const top = await this.exec("git", ["rev-parse", "--show-toplevel"], options);
    if (top.code !== 0 || (await realpath(gitOutputLine(top)).catch(() => undefined)) !== path)
      return unavailable;
    // Non-forced removal can delete ignored files. Keep ignored directories grouped.
    const result = await this.exec(
      "git",
      [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=normal",
        "--ignored=matching",
        "--ignore-submodules=none",
      ],
      options,
    );
    const changes =
      result.code === 0 && !result.killed && !result.truncated
        ? parseWorktreeChanges(result.stdout)
        : undefined;
    if (!changes) return unavailable;
    return { ...tree, status: changes.total ? "changed" : "clean", changes };
  }

  async loadWorktreeStatuses(
    trees: GitWorktree[],
    signal: AbortSignal,
    update: (tree: GitWorktree) => void,
  ) {
    const pending = trees.values();
    const worker = async () => {
      for (const tree of pending) {
        if (signal.aborted) return;
        if (tree.status !== "loading") continue;
        const inspected = await this.inspectWorktree(tree, signal).catch(() => ({
          ...tree,
          status: "unavailable" as const,
        }));
        if (!signal.aborted) update(inspected);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  async recheckWorktree(selected: GitWorktree): Promise<GitWorktree> {
    const entry = (await this.getWorktreeInventory()).find((tree) => tree.path === selected.path);
    if (!entry || entry.bare || entry.branch !== selected.branch || entry.head !== selected.head) {
      throw new Error("Worktree changed since selection. Select it again.");
    }
    return this.inspectWorktree(await this.checkoutFromEntry(entry, await realpath(this.cwd)));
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
    if (worktree.status === "loading" || worktree.status === "unavailable")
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
    const target = await this.recheckWorktree(selected);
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
