import { constants } from "node:fs";
import { access, lstat, mkdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import type { PiExec, WorktreeInventoryEntry } from "./git-worktrees.ts";

export type WorktreeCreationInput = { branch: string; directory: string; base: string };

/** A validated checkout to create, shown to the user before Git changes anything. */
export type WorktreeCreationPlan = { path: string; branch: string } & (
  | { kind: "existing" }
  | { kind: "new"; base: string; commit: string }
);

type PiExecResult = Awaited<ReturnType<PiExec>>;

/** Git's one-line stdout without its trailing newline. */
export function gitOutputLine(result: PiExecResult): string {
  return result.stdout.replace(/\n$/, "");
}

/** Git's error text for a failed command, or its exit code when stderr is empty. */
export function gitFailureDetail(result: PiExecResult): string {
  return result.stderr.trim() || `Git exit ${result.code}`;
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

async function requireWorktreeCreator(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error("PI_WORKTREE_CREATOR must be an absolute path.");
  try {
    await access(path, constants.X_OK);
    if ((await stat(path)).isFile()) return;
  } catch {
    // Do not expose details from the user's executable path.
  }
  throw new Error("PI_WORKTREE_CREATOR must point to an executable file.");
}

export class WorktreeCreation {
  private readonly exec: PiExec;
  private readonly cwd: string;
  private readonly directoryOverride: string | undefined;

  constructor(exec: PiExec, cwd: string, directoryOverride?: string) {
    this.exec = exec;
    this.cwd = cwd;
    this.directoryOverride = directoryOverride;
  }

  private git(args: string[], cwd = this.cwd) {
    return this.exec("git", args, { cwd });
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

  private async resolveCommit(base: string): Promise<string> {
    if (base.includes("\0")) throw new Error("Invalid worktree base revision.");
    const result = await this.git([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${base}^{commit}`,
    ]);
    if (result.code !== 0) throw new Error(`Worktree base does not resolve to a commit: ${base}`);
    return result.stdout.trim();
  }

  async plan({ branch, directory, base }: WorktreeCreationInput): Promise<WorktreeCreationPlan> {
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
    return { kind: "new", path, branch, base, commit: await this.resolveCommit(base) };
  }

  async create(
    plan: WorktreeCreationPlan,
    creator: string | undefined,
    inventory: () => Promise<WorktreeInventoryEntry[]>,
  ): Promise<void> {
    await requireUnusedWorktreePath(plan.path);
    if (creator) await requireWorktreeCreator(creator);
    await mkdir(dirname(plan.path), { recursive: true });
    if (creator) {
      const commit =
        plan.kind === "new" ? plan.commit : await this.existingBranchCommit(plan.branch);
      const path = join(await realpath(dirname(plan.path)), basename(plan.path));
      const args = [plan.kind, plan.path, plan.branch, commit];
      const result = await this.exec(creator, args, { cwd: this.cwd }).catch(() => undefined);
      if (!result || result.killed || result.truncated || result.code !== 0)
        throw new Error("Worktree creator failed. Check the destination before retrying.");
      await this.verifyCreatedWorktree(await inventory(), { path, branch: plan.branch, commit });
      return;
    }

    const args =
      plan.kind === "existing"
        ? ["--no-guess-remote", "--", plan.path, plan.branch]
        : ["-b", plan.branch, "--", plan.path, plan.commit];
    const result = await this.git(["worktree", "add", ...args]);
    if (result.code !== 0) throw new Error(`Cannot create worktree: ${gitFailureDetail(result)}`);
  }

  private async existingBranchCommit(branch: string): Promise<string> {
    const result = await this.git(["show-ref", "--verify", "--hash", `refs/heads/${branch}`]);
    if (result.code !== 0) throw new Error("Cannot resolve the existing local branch.");
    return gitOutputLine(result);
  }

  private async verifyCreatedWorktree(
    inventory: WorktreeInventoryEntry[],
    { path, branch, commit }: { path: string; branch: string; commit: string },
  ): Promise<void> {
    const entry = inventory.find((tree) => tree.path === path && !tree.bare && !tree.prunable);
    if (!entry || (await realpath(path).catch(() => undefined)) !== path)
      throw new Error("Worktree creator did not register a checkout at the confirmed path.");
    if (entry.branch !== branch) throw new Error("Worktree creator checked out the wrong branch.");
    if (entry.head !== commit) throw new Error("Worktree creator checked out the wrong commit.");

    // A stale registration alone does not prove the checkout is still there.
    const checkout = await this.git(
      ["rev-parse", "--show-toplevel", "HEAD", "--symbolic-full-name", "HEAD"],
      path,
    );
    if (
      checkout.code !== 0 ||
      gitOutputLine(checkout) !== `${path}\n${commit}\nrefs/heads/${branch}`
    )
      throw new Error("Worktree creator left a checkout that does not match Git's worktree list.");
  }
}
