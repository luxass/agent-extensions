import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import { GitWorktrees, type PiExec } from "../src/git-worktrees.ts";

const execFileAsync = promisify(execFile);

async function creationFixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-creator-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const cwd = join(repo, "nested");
  await mkdir(cwd, { recursive: true });
  const creator = join(root, "custom creator");
  await writeFile(creator, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Creator Test",
    GIT_COMMITTER_NAME: "Creator Test",
    GIT_AUTHOR_EMAIL: "creator@example.invalid",
    GIT_COMMITTER_EMAIL: "creator@example.invalid",
  };
  const git = async (...args: string[]) => {
    const result = await execFileAsync("git", args, { cwd, env });
    return result.stdout.trim();
  };
  await git("init", "-b", "main", repo);
  await git("commit", "--allow-empty", "-m", "First");
  const first = await git("rev-parse", "HEAD");
  await git("branch", "existing");
  await git("commit", "--allow-empty", "-m", "Second");

  const calls: string[][] = [];
  function worktrees(onCreate: () => Promise<number>, executable = creator) {
    const exec: PiExec = async (command, args, options) => {
      let code = 0;
      let stdout = "";
      let stderr = "";
      if (command === "git") {
        try {
          ({ stdout, stderr } = await execFileAsync(command, args, { cwd: options?.cwd, env }));
        } catch (error) {
          const failure = error as { code?: number };
          if (typeof failure.code !== "number") throw error;
          code = failure.code;
        }
      } else {
        assert.equal(command, creator);
        assert.equal(options?.cwd, cwd);
        calls.push(args);
        code = await onCreate();
        stdout = "private stdout";
        stderr = "private stderr";
      }
      return { code, stdout, stderr, killed: false, truncated: false };
    };
    return new GitWorktrees(exec, cwd, "", executable);
  }
  return { repo, creator, first, git, calls, worktrees };
}

for (const kind of ["new", "existing"] as const) {
  test(`creator receives literal ${kind} checkout arguments from the session directory`, async (t) => {
    const { creator, first, git, calls, worktrees } = await creationFixture(t);
    const branch = kind === "new" ? "feature/foo;$x" : "existing";
    const trees = worktrees(async () => {
      if (kind === "new") await git("worktree", "add", "-b", branch, "--", plan.path, first);
      else await git("worktree", "add", "--", plan.path, branch);
      return 0;
    });
    assert.equal(trees.creator, creator);
    const plan = await trees.planWorktreeCreation({ branch, directory: "topic $x", base: "HEAD~" });
    await trees.createWorktree(plan);
    assert.deepEqual(calls, [[kind, plan.path, branch, first]]);
  });

  test(`creator cannot move the expected ${kind} commit`, async (t) => {
    const { git, worktrees } = await creationFixture(t);
    const branch = kind === "new" ? "topic" : "existing";
    const trees = worktrees(async () => {
      await git("worktree", "add", "-B", branch, "--", plan.path, "HEAD");
      return 0;
    });
    const plan = await trees.planWorktreeCreation({ branch, directory: "topic", base: "HEAD~" });
    await assert.rejects(trees.createWorktree(plan), /wrong commit/);
    assert.equal(await git("-C", plan.path, "rev-parse", "HEAD"), await git("rev-parse", "HEAD"));
  });
}

const input = { branch: "topic", directory: "topic", base: "HEAD" };

for (const mismatch of ["path", "branch"]) {
  test(`creator must register the confirmed ${mismatch}`, async (t) => {
    const { git, worktrees } = await creationFixture(t);
    const trees = worktrees(async () => {
      const branch = mismatch === "branch" ? "other" : plan.branch;
      const path = mismatch === "path" ? `${plan.path}-other` : plan.path;
      await git("worktree", "add", "-b", branch, "--", path, "HEAD");
      return 0;
    });
    const plan = await trees.planWorktreeCreation(input);
    await assert.rejects(trees.createWorktree(plan), /confirmed path|wrong branch/);
  });
}

test("creator failures hide output and never fall back to git worktree add", async (t) => {
  const { calls, worktrees } = await creationFixture(t);
  for (const failure of ["throw", "exit"]) {
    const trees = worktrees(async () => {
      if (failure === "throw") throw new Error("private exception");
      return 1;
    });
    const plan = await trees.planWorktreeCreation(input);
    await assert.rejects(trees.createWorktree(plan), {
      message: "Worktree creator failed. Check the destination before retrying.",
    });
    assert.equal((await trees.listWorktrees()).length, 1);
  }
  assert.equal(calls.length, 2);
});

test("only an absolute executable file can override Git; empty disables the creator", async (t) => {
  const { repo, calls, worktrees } = await creationFixture(t);
  const file = join(repo, "not executable");
  await writeFile(file, "");
  for (const executable of ["./creator", repo, file, `${file} --flag`]) {
    const trees = worktrees(async () => 0, executable);
    const plan = await trees.planWorktreeCreation(input);
    await assert.rejects(trees.createWorktree(plan), /PI_WORKTREE_CREATOR/);
  }
  const trees = worktrees(async () => 0, "");
  assert.equal(trees.creator, undefined);
  await trees.createWorktree(await trees.planWorktreeCreation(input));
  assert.deepEqual(calls, []);
});
