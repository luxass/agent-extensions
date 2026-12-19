import { randomUUID } from "node:crypto";

import type { PiExec } from "./git-worktrees.ts";

/** The GitHub item type selected separately from its number. */
export type GitHubWorktreeSourceKind = "issue" | "pr";

type GitHubWorktreeMetadata = Readonly<{
  repository: string;
  number: number;
  title: string;
  url: string;
  branch: string;
}>;

/** Read-only pull request metadata; the head has not yet been fetched. */
export type GitHubPullRequestWorktreeSource = GitHubWorktreeMetadata &
  Readonly<{ kind: "pr"; headRefOid: string }>;

/** An issue suggests a branch only; a pull request also supplies the expected head commit. */
export type GitHubWorktreeSource =
  | (GitHubWorktreeMetadata & Readonly<{ kind: "issue" }>)
  | GitHubPullRequestWorktreeSource;

const GITHUB_HEAD_OID = /^[0-9a-f]{40}$/;

function githubWorktreeNumber(input: string): number {
  const value = input.trim();
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error("Invalid GitHub number. Enter a positive issue or pull request number.");
  }
  return number;
}

function githubOriginRepository(url: string): string | undefined {
  // Only recognize explicit github.com URLs. Do not guess from branch tracking, other remotes or GH_REPO.
  const match =
    /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  if (!match) return undefined;
  const [, owner, repository] = match;
  if (!owner || !repository || repository === "." || repository === "..") return undefined;
  return `${owner}/${repository}`;
}

function githubWorktreeBranch(
  kind: GitHubWorktreeSourceKind,
  number: number,
  title: string,
): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${kind}/${number}${slug ? `-${slug}` : ""}`;
}

/** Resolve GitHub worktree sources against the current repository's github.com origin. */
export class GitHubWorktreeSources {
  private readonly exec: PiExec;
  private readonly cwd: string;

  constructor(exec: PiExec, cwd: string) {
    this.exec = exec;
    this.cwd = cwd;
  }

  private async githubOrigin(): Promise<string> {
    // get-url expands Git's insteadOf rules, so this is the URL Git will actually fetch from.
    const result = await this.exec("git", ["remote", "get-url", "origin"], { cwd: this.cwd });
    const repository =
      result.code === 0 &&
      !result.truncated &&
      githubOriginRepository(result.stdout.replace(/\r?\n$/, ""));
    if (!repository)
      throw new Error(
        "Cannot resolve GitHub worktree source. Set origin to a github.com HTTPS or SSH repository.",
      );
    return repository;
  }

  /** Look up a suggestion without fetching any Git objects or changing refs. */
  async viewGitHubWorktreeSource(
    kind: GitHubWorktreeSourceKind,
    input: string,
  ): Promise<GitHubWorktreeSource> {
    const number = githubWorktreeNumber(input);
    const repository = await this.githubOrigin();
    const fields = kind === "pr" ? "number,title,url,headRefOid" : "number,title,url";
    const result = await this.exec(
      "gh",
      [kind, "view", String(number), "--repo", `github.com/${repository}`, "--json", fields],
      {
        cwd: this.cwd,
        timeout: 30_000,
      },
    );
    if (result.code !== 0 || result.killed || result.truncated) {
      throw new Error(
        `Cannot look up GitHub worktree source: ${kind} #${number} in ${repository}. Check gh authentication and repository access.`,
      );
    }
    let item: unknown;
    try {
      item = JSON.parse(result.stdout);
    } catch {
      throw new Error("Cannot read GitHub worktree metadata. gh did not return valid JSON.");
    }
    const expectedUrl = `https://github.com/${repository}/${kind === "pr" ? "pull" : "issues"}/${number}`;
    if (
      typeof item !== "object" ||
      item === null ||
      !("number" in item) ||
      item.number !== number ||
      !("url" in item) ||
      typeof item.url !== "string" ||
      item.url.toLowerCase() !== expectedUrl.toLowerCase()
    ) {
      throw new Error(
        "GitHub worktree source does not match the requested repository, item type, and number.",
      );
    }
    if (!("title" in item) || typeof item.title !== "string")
      throw new Error("GitHub worktree metadata is missing a title.");
    const metadata = {
      repository,
      number,
      title: item.title,
      url: item.url,
      branch: githubWorktreeBranch(kind, number, item.title),
    };
    if (kind === "issue") return { kind, ...metadata };
    if (
      !("headRefOid" in item) ||
      typeof item.headRefOid !== "string" ||
      !GITHUB_HEAD_OID.test(item.headRefOid)
    ) {
      throw new Error("GitHub pull request metadata is missing a valid head commit.");
    }
    return { kind, ...metadata, headRefOid: item.headRefOid };
  }

  /** After confirmation, fetch the base repository's pull ref and return its verified commit for a new branch. */
  async fetchGitHubPullRequestHead(source: GitHubPullRequestWorktreeSource): Promise<string> {
    if (
      source.kind !== "pr" ||
      !Number.isSafeInteger(source.number) ||
      source.number < 1 ||
      !GITHUB_HEAD_OID.test(source.headRefOid)
    ) {
      throw new Error("Invalid GitHub pull request worktree source.");
    }
    const repository = await this.githubOrigin();
    if (repository.toLowerCase() !== source.repository.toLowerCase()) {
      throw new Error(
        "GitHub origin changed since lookup. Look up the pull request again before fetching.",
      );
    }
    // Use origin, not the fork or author branch. An empty refmap disables configured destination refs.
    // Verify a private ref instead of FETCH_HEAD, which another Git process could replace.
    const fetchedRef = `refs/pi-worktrees/pull/${randomUUID()}`;
    const options = { cwd: this.cwd };
    try {
      const result = await this.exec(
        "git",
        [
          "fetch",
          "--no-tags",
          "--no-prune",
          "--no-prune-tags",
          "--no-recurse-submodules",
          "--no-auto-maintenance",
          "--no-write-fetch-head",
          "--refmap=",
          "--",
          "origin",
          `refs/pull/${source.number}/head:${fetchedRef}`,
        ],
        { ...options, timeout: 120_000 },
      );
      // Do not surface fetch stderr: it can include remote URLs with credentials.
      if (result.code !== 0 || result.killed)
        throw new Error(
          `Cannot fetch GitHub pull request from origin: #${source.number} (Git exit ${result.code}).`,
        );
      const fetched = await this.exec(
        "git",
        ["rev-parse", "--verify", "--end-of-options", fetchedRef],
        options,
      );
      if (fetched.code !== 0 || fetched.stdout.trim() !== source.headRefOid) {
        throw new Error(
          "Fetched GitHub pull request head does not match GitHub metadata. Look up the pull request again before creating a worktree.",
        );
      }
      const object = await this.exec("git", ["cat-file", "-t", source.headRefOid], options);
      if (object.code !== 0 || object.stdout.trim() !== "commit")
        throw new Error("Fetched GitHub pull request head is not a commit.");
      return source.headRefOid;
    } finally {
      await this.removePullRequestRef(fetchedRef);
    }
  }

  private async removePullRequestRef(fetchedRef: string): Promise<void> {
    const removed = await this.exec("git", ["update-ref", "-d", fetchedRef], { cwd: this.cwd });
    if (removed.code !== 0)
      throw new Error(`Cannot clean up temporary GitHub pull request ref: ${fetchedRef}`);
  }
}
