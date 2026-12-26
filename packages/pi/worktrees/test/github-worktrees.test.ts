import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";

import type { PiExec } from "../src/git-worktrees.ts";
import { GitHubWorktreeSources } from "../src/github-worktrees.ts";
import { execResult, worktreeGitFixture } from "./worktree-fixture.ts";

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

function githubSourceFixture(metadata: unknown, origin = "git@github.com:Owner/Repo.git") {
  const cwd = "/repo with spaces";
  const calls: string[][] = [];
  const exec: PiExec = async (command, args, options) => {
    expect(options?.cwd).toBe(cwd);
    calls.push([command, ...args]);
    if (command === "gh") return execResult(JSON.stringify(metadata));
    expect([command, ...args]).toStrictEqual(["git", "remote", "get-url", "origin"]);
    return execResult(`${origin}\n`);
  };
  return { calls, sources: new GitHubWorktreeSources(exec, cwd) };
}

it("issue lookup uses origin explicitly and suggests a Git-safe branch without fetching", async () => {
  const { calls, sources } = githubSourceFixture(ISSUE);
  expect(await sources.viewGitHubWorktreeSource("issue", " 0017 ")).toStrictEqual({
    ...ISSUE,
    kind: "issue",
    repository: "Owner/Repo",
    branch: "issue/17-fix-cafe-tui-1",
  });
  expect(calls).toStrictEqual([
    ["git", "remote", "get-url", "origin"],
    ["gh", "issue", "view", "17", "--repo", "github.com/Owner/Repo", "--json", "number,title,url"],
  ]);
});

it("PR lookup returns the expected head commit without fetching", async () => {
  const { calls, sources } = githubSourceFixture(PR, "ssh://git@github.com/Owner/Repo.git");
  expect(await sources.viewGitHubWorktreeSource("pr", "17")).toStrictEqual({
    ...PR,
    kind: "pr",
    repository: "Owner/Repo",
    branch: "pr/17-fix-the-build",
  });
  expect(calls).toStrictEqual([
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

it("invalid GitHub numbers never run Git or gh", async () => {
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
    await expect(sources.viewGitHubWorktreeSource("issue", input)).rejects.toThrow(
      /Invalid GitHub number/,
    );
  }
  expect(calls).toStrictEqual([]);
});

it("rejects a non-GitHub origin and gh metadata for another repository, type, or number", async () => {
  const nonGitHub = githubSourceFixture(PR, "https://github.com.evil.example/Owner/Repo.git");
  await expect(nonGitHub.sources.viewGitHubWorktreeSource("pr", "17")).rejects.toThrow(
    /Set origin to a github\.com/,
  );
  expect(nonGitHub.calls).toHaveLength(1);
  for (const item of [
    { ...PR, url: "https://github.com/Other/Repo/pull/17" },
    { ...PR, url: "https://github.com/Owner/Repo/issues/17" },
    { ...PR, number: 18 },
  ]) {
    await expect(
      githubSourceFixture(item).sources.viewGitHubWorktreeSource("pr", "17"),
    ).rejects.toThrow(/does not match/);
  }
  const invalidOid = githubSourceFixture({ ...PR, headRefOid: "HEAD" });
  await expect(invalidOid.sources.viewGitHubWorktreeSource("pr", "17")).rejects.toThrow(
    /missing a valid head commit/,
  );
});

it("rejects a GitHub origin repository changed after confirmation metadata was read", async () => {
  let origin = "https://github.com/Owner/Repo.git";
  const exec: PiExec = async (command, args) => {
    if (command === "gh") return execResult(JSON.stringify(PR));
    expect([command, ...args]).toStrictEqual(["git", "remote", "get-url", "origin"]);
    return execResult(`${origin}\n`);
  };
  const sources = new GitHubWorktreeSources(exec, "/repo");
  const source = await sources.viewGitHubWorktreeSource("pr", "17");
  if (source.kind !== "pr") expect.fail("Expected a pull request source");
  origin = "https://github.com/Other/Repo.git";
  await expect(sources.fetchGitHubPullRequestHead(source)).rejects.toThrow(
    /origin changed since lookup/,
  );
});

async function githubPullRefFixture() {
  const { temp, run: git, exec } = await worktreeGitFixture();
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

  const githubExec: PiExec = async (command, args, options) => {
    expect(options?.cwd).toBe(repo);
    if (command === "gh") return execResult(JSON.stringify({ ...PR, headRefOid: head }));
    expect(command).toBe("git");
    if (args.join(" ") === "remote get-url origin") {
      // Simulate only the GitHub identity; Git actually fetches from the local base repository.
      return execResult("https://github.com/Owner/Repo.git\n");
    }
    return exec(command, args, options);
  };
  const sources = new GitHubWorktreeSources(githubExec, repo);
  const source = await sources.viewGitHubWorktreeSource("pr", "17");
  if (source.kind !== "pr") expect.fail("Expected a pull request source");
  return { base, head, fetchHead, git, remote, repo, exec, source, sources };
}

it("fetches the base repository's fork PR ref without touching branches, tags, or FETCH_HEAD", async () => {
  const { base, head, fetchHead, git, repo, exec, source, sources } = await githubPullRefFixture();
  const refs = await git(repo, "show-ref");
  expect((await exec("git", ["cat-file", "-t", head], { cwd: repo })).code).not.toBe(0);
  expect(await sources.fetchGitHubPullRequestHead(source)).toBe(head);
  expect(await git(repo, "cat-file", "-t", head)).toBe("commit");
  expect(await git(repo, "show-ref")).toBe(refs);
  expect(await readFile(fetchHead, "utf8")).toBe(`${base}\t\tprevious fetch\n`);
});

it("rejects a head that moved since lookup and removes its temporary ref", async () => {
  const { base, git, remote, repo, source, sources } = await githubPullRefFixture();
  const refs = await git(repo, "show-ref");
  await git(remote, "update-ref", "refs/pull/17/head", base);
  await expect(sources.fetchGitHubPullRequestHead(source)).rejects.toThrow(
    /head does not match GitHub metadata/,
  );
  expect(await git(repo, "show-ref")).toBe(refs);
});
