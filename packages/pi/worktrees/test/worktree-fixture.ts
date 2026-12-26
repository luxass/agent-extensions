import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { onTestFinished } from "vitest";

import type { PiExec } from "../src/git-worktrees.ts";

const execFileAsync = promisify(execFile);

export function execResult(stdout: string, code = 0, stderr = "") {
  return { stdout, code, stderr, killed: false, truncated: false };
}

export async function worktreeGitFixture() {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-worktrees-")));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: temp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Worktree Test",
    GIT_COMMITTER_NAME: "Worktree Test",
    GIT_AUTHOR_EMAIL: "worktrees@example.invalid",
    GIT_COMMITTER_EMAIL: "worktrees@example.invalid",
  };
  const exec: PiExec = async (command, args, options) => {
    try {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd: options?.cwd,
        timeout: options?.timeout,
        env,
      });
      return execResult(stdout, 0, stderr);
    } catch (error) {
      const failure = error as { code?: number; stdout: string; stderr: string };
      if (typeof failure.code !== "number") throw error;
      return execResult(failure.stdout, failure.code, failure.stderr);
    }
  };
  const run = async (cwd: string, ...args: string[]) => {
    const { code, stdout, stderr } = await exec("git", args, { cwd });
    if (code !== 0) {
      throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${code}): ${stderr.trim()}`);
    }
    return stdout.trim();
  };
  return { temp, exec, run };
}
