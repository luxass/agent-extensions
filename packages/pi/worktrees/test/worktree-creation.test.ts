import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";

import { GitWorktrees, type PiExec } from "../src/git-worktrees.ts";
import { execResult, worktreeGitFixture } from "./worktree-fixture.ts";

async function creationFixture() {
  const { temp: root, exec: runGit, run } = await worktreeGitFixture();
  const repo = join(root, "repo");
  const cwd = join(repo, "nested");
  await mkdir(cwd, { recursive: true });
  const creator = join(root, "custom creator");
  await writeFile(creator, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const git = (...args: string[]) => run(cwd, ...args);
  await git("init", "-b", "main", repo);
  await git("commit", "--allow-empty", "-m", "First");
  const first = await git("rev-parse", "HEAD");
  await git("branch", "existing");
  await git("commit", "--allow-empty", "-m", "Second");

  const calls: { command: string; args: string[]; cwd: string | undefined }[] = [];
  function worktrees(onCreate: () => Promise<number>, executable = creator) {
    const exec: PiExec = async (command, args, options) => {
      if (command === "git") return runGit(command, args, options);
      calls.push({ command, args, cwd: options?.cwd });
      return execResult("private stdout", await onCreate(), "private stderr");
    };
    return new GitWorktrees(exec, cwd, "", executable);
  }
  return { repo, cwd, creator, first, git, calls, worktrees };
}

it.each(["new", "existing"])(
  "creator receives literal %s checkout arguments from the session directory",
  async (kind) => {
    const { repo, creator, cwd, first, git, calls, worktrees } = await creationFixture();
    const branch = kind === "new" ? "feature/foo;$x" : "existing";
    const trees = worktrees(async () => {
      if (kind === "new") await git("worktree", "add", "-b", branch, "--", plan.path, first);
      else await git("worktree", "add", "--", plan.path, branch);
      return 0;
    });
    expect(trees.creator).toBe(creator);
    const plan = await trees.planWorktreeCreation({
      branch,
      directory: "topic $x",
      base: kind === "new" ? "HEAD~" : "HEAD",
    });
    await trees.createWorktree(plan);
    const path = join(`${repo}.worktrees`, "topic $x");
    expect(calls).toStrictEqual([{ command: creator, cwd, args: [kind, path, branch, first] }]);
  },
);

it.each(["new", "existing"])(
  "rejects a creator's wrong %s commit without deleting the checkout",
  async (kind) => {
    const { creator, cwd, calls, git, worktrees } = await creationFixture();
    const branch = kind === "new" ? "topic" : "existing";
    const wrongCommit = await git("rev-parse", "HEAD");
    const trees = worktrees(async () => {
      await git("worktree", "add", "-B", branch, "--", plan.path, "HEAD");
      return 0;
    });
    const plan = await trees.planWorktreeCreation({ branch, directory: "topic", base: "HEAD~" });
    await expect(trees.createWorktree(plan)).rejects.toThrow(/wrong commit/);
    expect(calls).toMatchObject([{ command: creator, cwd }]);
    expect(await git("-C", plan.path, "rev-parse", "HEAD")).toBe(wrongCommit);
  },
);

const input = { branch: "topic", directory: "topic", base: "HEAD" };

it.each(["path", "branch"])("creator must register the confirmed %s", async (mismatch) => {
  const { creator, cwd, calls, git, worktrees } = await creationFixture();
  const trees = worktrees(async () => {
    const branch = mismatch === "branch" ? "other" : plan.branch;
    const path = mismatch === "path" ? `${plan.path}-other` : plan.path;
    await git("worktree", "add", "-b", branch, "--", path, "HEAD");
    return 0;
  });
  const plan = await trees.planWorktreeCreation(input);
  await expect(trees.createWorktree(plan)).rejects.toThrow(
    mismatch === "path" ? /confirmed path/ : /wrong branch/,
  );
  expect(calls).toMatchObject([{ command: creator, cwd }]);
});

it("creator failures hide output and never fall back to git worktree add", async () => {
  const { calls, creator, cwd, worktrees } = await creationFixture();
  for (const failure of ["throw", "exit"]) {
    const trees = worktrees(async () => {
      if (failure === "throw") throw new Error("private exception");
      return 1;
    });
    const plan = await trees.planWorktreeCreation(input);
    await expect(trees.createWorktree(plan)).rejects.toMatchObject({
      message: "Worktree creator failed. Check the destination before retrying.",
    });
    expect(await trees.listWorktrees()).toHaveLength(1);
  }
  expect(calls).toMatchObject([
    { command: creator, cwd },
    { command: creator, cwd },
  ]);
});

it("only an absolute executable file can override Git; empty disables the creator", async () => {
  const { repo, creator, calls, worktrees } = await creationFixture();
  const file = join(repo, "not executable");
  await writeFile(file, "");
  const relative = worktrees(async () => 0, "./creator");
  const plan = await relative.planWorktreeCreation(input);
  await expect(relative.createWorktree(plan)).rejects.toThrow(/PI_WORKTREE_CREATOR.*absolute path/);
  for (const executable of [repo, file, `${creator} --flag`]) {
    const trees = worktrees(async () => 0, executable);
    await expect(trees.createWorktree(plan), executable).rejects.toThrow(
      /PI_WORKTREE_CREATOR.*executable file/,
    );
  }
  const trees = worktrees(async () => 0, "");
  expect(trees.creator).toBeUndefined();
  await trees.createWorktree(await trees.planWorktreeCreation(input));
  expect(calls).toStrictEqual([]);
});
