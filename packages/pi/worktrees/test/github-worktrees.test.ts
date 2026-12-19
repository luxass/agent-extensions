import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import type { PiExec } from "../src/git-worktrees.ts";
import { GitHubWorktreeSources } from "../src/github-worktrees.ts";

const HEAD_OID = "a".repeat(40);
const ISSUE = {
  number: 17,
  title: "  Fix café / TUI: @{-1}!  ",
  url: "https://github.com/Owner/Repo/issues/17",
};
const PR = {
  number: 17,
  title: "Fix the build",
  url: "https://github.com/Owner/Repo/pull/17",
  headRefOid: HEAD_OID,
};
const execFileAsync = promisify(execFile);

function execResult(stdout: string, code = 0, stderr = "") {
  return { stdout, code, stderr, killed: false, truncated: false };
}

function githubSourceFixture(metadata: unknown, origin = "git@github.com:Owner/Repo.git") {
  const cwd = "/repo with spaces";
  const calls: string[][] = [];
  const exec: PiExec = async (command, args, options) => {
    assert.equal(options?.cwd, cwd);
    calls.push([command, ...args]);
    if (command === "gh") return execResult(JSON.stringify(metadata));
    assert.deepEqual([command, ...args], ["git", "remote", "get-url", "origin"]);
    return execResult(`${origin}\n`);
  };
  return { calls, sources: new GitHubWorktreeSources(exec, cwd) };
}

test("issue lookup uses origin explicitly and suggests a Git-safe branch without fetching", async () => {
  const { calls, sources } = githubSourceFixture(ISSUE);
  assert.deepEqual(await sources.viewGitHubWorktreeSource("issue", " 0017 "), {
    ...ISSUE,
    kind: "issue",
    repository: "Owner/Repo",
    branch: "issue/17-fix-cafe-tui-1",
  });
  assert.deepEqual(calls, [
    ["git", "remote", "get-url", "origin"],
    ["gh", "issue", "view", "17", "--repo", "github.com/Owner/Repo", "--json", "number,title,url"],
  ]);
});

test("PR lookup returns the expected head commit without fetching", async () => {
  const { calls, sources } = githubSourceFixture(PR, "ssh://git@github.com/Owner/Repo.git");
  assert.deepEqual(await sources.viewGitHubWorktreeSource("pr", "17"), {
    ...PR,
    kind: "pr",
    repository: "Owner/Repo",
    branch: "pr/17-fix-the-build",
  });
  assert.deepEqual(calls, [
    ["git", "remote", "get-url", "origin"],
    [
      "gh",
      "pr",
      "view",
      "17",
      "--repo",
      "github.com/Owner/Repo",
      "--json",
      "number,title,url,headRefOid",
    ],
  ]);
});

test("invalid GitHub numbers never run Git or gh", async () => {
  const { calls, sources } = githubSourceFixture(ISSUE);
  for (const input of [
    "",
    "0",
    "-1",
    "+1",
    "1.2",
    "1e2",
    "#17",
    "https://github.com/Owner/Repo/issues/17",
    "--repo",
    "9007199254740992",
  ]) {
    await assert.rejects(sources.viewGitHubWorktreeSource("issue", input), /Invalid GitHub number/);
  }
  assert.deepEqual(calls, []);
});

test("rejects a non-GitHub origin and gh metadata for another repository, type, or number", async () => {
  const nonGitHub = githubSourceFixture(PR, "https://github.com.evil.example/Owner/Repo.git");
  await assert.rejects(
    nonGitHub.sources.viewGitHubWorktreeSource("pr", "17"),
    /Set origin to a github\.com/,
  );
  assert.equal(nonGitHub.calls.length, 1);
  for (const item of [
    { ...PR, url: "https://github.com/Other/Repo/pull/17" },
    { ...PR, url: "https://github.com/Owner/Repo/issues/17" },
    { ...PR, number: 18 },
  ]) {
    await assert.rejects(
      githubSourceFixture(item).sources.viewGitHubWorktreeSource("pr", "17"),
      /does not match/,
    );
  }
  const invalidOid = githubSourceFixture({ ...PR, headRefOid: "HEAD" });
  await assert.rejects(
    invalidOid.sources.viewGitHubWorktreeSource("pr", "17"),
    /missing a valid head commit/,
  );
});

test("rejects a GitHub origin repository changed after confirmation metadata was read", async () => {
  let origin = "https://github.com/Owner/Repo.git";
  const exec: PiExec = async (command, args) => {
    if (command === "gh") return execResult(JSON.stringify(PR));
    assert.deepEqual([command, ...args], ["git", "remote", "get-url", "origin"]);
    return execResult(`${origin}\n`);
  };
  const sources = new GitHubWorktreeSources(exec, "/repo");
  const source = await sources.viewGitHubWorktreeSource("pr", "17");
  assert.equal(source.kind, "pr");
  origin = "https://github.com/Other/Repo.git";
  await assert.rejects(sources.fetchGitHubPullRequestHead(source), /origin changed since lookup/);
});

async function githubPullRefFixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), "pi-github-worktrees-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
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
  const runGit = async (cwd: string, args: string[], timeout?: number) => {
    try {
      const { stdout, stderr } = await execFileAsync("git", args, { cwd, env, timeout });
      return execResult(stdout, 0, stderr);
    } catch (error) {
      const failure = error as { code?: number; stdout: string; stderr: string };
      if (typeof failure.code !== "number") throw error;
      return execResult(failure.stdout, failure.code, failure.stderr);
    }
  };
  const git = async (cwd: string, ...args: string[]) => {
    const result = await runGit(cwd, args);
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const remote = join(temp, "base");
  const repo = join(temp, "local");
  await git(temp, "init", "-b", "main", remote);
  await git(remote, "commit", "--allow-empty", "-m", "Base commit");
  await git(temp, "clone", remote, repo);
  const base = await git(remote, "rev-parse", "HEAD");
  const head = await git(remote, "commit-tree", "-p", base, "-m", "Fork commit", `${base}^{tree}`);
  await git(remote, "update-ref", "refs/pull/17/head", head);
  await git(remote, "tag", "fork-tag", head);
  await git(repo, "config", "--add", "remote.origin.fetch", "+refs/pull/*:refs/heads/unwanted/*");
  await git(repo, "config", "remote.origin.prune", "true");
  await git(repo, "config", "remote.origin.pruneTags", "true");
  await git(repo, "tag", "local-tag");
  const fetchHead = join(repo, ".git", "FETCH_HEAD");
  await writeFile(fetchHead, `${base}\t\tprevious fetch\n`);

  const exec: PiExec = async (command, args, options) => {
    assert.equal(options?.cwd, repo);
    if (command === "gh") return execResult(JSON.stringify({ ...PR, headRefOid: head }));
    assert.equal(command, "git");
    if (args.join(" ") === "remote get-url origin") {
      // Simulate only the GitHub identity; Git actually fetches from the local base repository.
      return execResult("https://github.com/Owner/Repo.git\n");
    }
    return runGit(repo, args, options?.timeout);
  };
  const sources = new GitHubWorktreeSources(exec, repo);
  const source = await sources.viewGitHubWorktreeSource("pr", "17");
  assert.equal(source.kind, "pr");
  return { base, head, fetchHead, git, remote, repo, runGit, source, sources };
}

test("fetches the base repository's fork PR ref without touching branches, tags, or FETCH_HEAD", async (t) => {
  const { base, head, fetchHead, git, repo, runGit, source, sources } =
    await githubPullRefFixture(t);
  const refs = await git(repo, "show-ref");
  assert.notEqual((await runGit(repo, ["cat-file", "-t", head])).code, 0);
  assert.equal(await sources.fetchGitHubPullRequestHead(source), head);
  assert.equal(await git(repo, "cat-file", "-t", head), "commit");
  assert.equal(await git(repo, "show-ref"), refs);
  assert.equal(await readFile(fetchHead, "utf8"), `${base}\t\tprevious fetch\n`);
});

test("rejects a head that moved since lookup and removes its temporary ref", async (t) => {
  const { base, git, remote, repo, source, sources } = await githubPullRefFixture(t);
  const refs = await git(repo, "show-ref");
  await git(remote, "update-ref", "refs/pull/17/head", base);
  await assert.rejects(
    sources.fetchGitHubPullRequestHead(source),
    /head does not match GitHub metadata/,
  );
  assert.equal(await git(repo, "show-ref"), refs);
});
