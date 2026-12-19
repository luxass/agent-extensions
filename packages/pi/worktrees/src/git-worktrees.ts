import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Pi's command runner, passed in so tests can stub Git, gh, and Rex. */
export type PiExec = ExtensionAPI["exec"];

type PiExecResult = Awaited<ReturnType<PiExec>>;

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

type WorktreeInventoryEntry = Omit<GitWorktree, "current" | "status"> & { bare: boolean };
/** A validated checkout to create, shown to the user before Git changes anything. */
export type WorktreeCreationPlan = { path: string; branch: string } & (
  | { kind: "existing" }
  | { kind: "new"; base: string; commit: string }
);

/** Git's one-line stdout without its trailing newline. */
function gitOutputLine(result: PiExecResult): string {
  return result.stdout.replace(/\n$/, "");
}

/** Git's error text for a failed command, or its exit code when stderr is empty. */
function gitFailureDetail(result: PiExecResult): string {
  return result.stderr.trim() || `Git exit ${result.code}`;
}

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

/**
 * Turn nested branch names into a single sibling folder name.
 */
export function worktreeDirectoryName(branch: string): string {
  return branch
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

async function requireUnusedWorktreePath(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error(`Worktree destination already exists: ${path}`);
}

/** Run Git from the Pi session's directory without changing the process directory. */
export class GitWorktrees {
  private readonly exec: PiExec;
  private readonly cwd: string;
  private readonly directoryOverride: string | undefined;

  constructor(exec: PiExec, cwd: string, directoryOverride = process.env.WT_DIR) {
    this.exec = exec;
    this.cwd = cwd;
    this.directoryOverride = directoryOverride;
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

  private async getWorktreeDirectory(): Promise<string> {
    if (this.directoryOverride) return resolve(this.cwd, this.directoryOverride);
    const common = await this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (common.code !== 0) throw new Error("Cannot find the shared Git directory.");
    const commonDirectory = gitOutputLine(common);
    if (basename(commonDirectory) === ".bare") return dirname(commonDirectory);
    if (basename(commonDirectory) === ".git") return `${dirname(commonDirectory)}.worktrees`;
    const top = await this.git(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0)
      throw new Error("Cannot find the worktree directory. Set WT_DIR to choose a directory.");
    return `${gitOutputLine(top)}.worktrees`;
  }

  private async hasRef(ref: string): Promise<boolean> {
    return (await this.git(["show-ref", "--verify", "--quiet", ref])).code === 0;
  }

  private async defaultWorktreeBase(): Promise<string> {
    const originHead = await this.git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    if (originHead.code === 0) {
      const remote = originHead.stdout.trim();
      const local = `refs/heads/${remote.slice("refs/remotes/origin/".length)}`;
      return remote.startsWith("refs/remotes/origin/") && (await this.hasRef(local))
        ? local
        : remote;
    }
    for (const branch of ["main", "master"]) {
      for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
        if (await this.hasRef(ref)) return ref;
      }
    }
    const currentBranch = await this.git(["symbolic-ref", "--quiet", "HEAD"]);
    return currentBranch.code === 0 ? currentBranch.stdout.trim() : "refs/heads/main";
  }

  /** Validate the destination and resolve the base commit before the user confirms creation. */
  async planWorktreeCreation({
    branch,
    directory,
    base,
  }: {
    branch: string;
    directory: string;
    base: string;
  }): Promise<WorktreeCreationPlan> {
    // check-ref-format --branch expands @{-1}; require the literal name back from Git.
    if (!branch || branch.startsWith("-") || branch.includes("\0"))
      throw new Error("Invalid worktree branch name.");
    const check = await this.git(["check-ref-format", "--branch", branch]);
    if (check.code !== 0 || check.stdout !== `${branch}\n`)
      throw new Error(`Invalid worktree branch name: ${branch}`);
    if (
      !directory ||
      [".", "..", ".git", ".bare"].includes(directory.toLowerCase()) ||
      /[/\\\p{Cc}]/u.test(directory)
    ) {
      throw new Error("Invalid worktree directory. Enter one folder name, not a path.");
    }
    const path = join(await this.getWorktreeDirectory(), directory);
    await requireUnusedWorktreePath(path);
    if (await this.hasRef(`refs/heads/${branch}`)) return { kind: "existing", path, branch };

    base ||= await this.defaultWorktreeBase();
    if (base.includes("\0")) throw new Error("Invalid worktree base revision.");
    const result = await this.git([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${base}^{commit}`,
    ]);
    if (result.code !== 0) throw new Error(`Worktree base does not resolve to a commit: ${base}`);
    return { kind: "new", path, branch, base, commit: result.stdout.trim() };
  }

  /** Create the confirmed checkout, refusing to use a destination that already exists. */
  async createWorktree(plan: WorktreeCreationPlan): Promise<void> {
    await requireUnusedWorktreePath(plan.path);
    await mkdir(dirname(plan.path), { recursive: true });
    const args =
      plan.kind === "existing"
        ? ["--no-guess-remote", "--", plan.path, plan.branch]
        : ["-b", plan.branch, "--", plan.path, plan.commit];
    const result = await this.git(["worktree", "add", ...args]);
    if (result.code !== 0) throw new Error(`Cannot create worktree: ${gitFailureDetail(result)}`);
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
