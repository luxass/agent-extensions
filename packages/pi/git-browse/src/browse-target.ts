import type { BrowseLineRange, BrowseRequest } from "./browse-arguments.ts";
import type { BrowseRemote } from "./browse-remotes.ts";
import { type BrowseRepository, GitBrowseError } from "./browse-repository.ts";

export type BrowseRef = { kind: "branch"; name: string } | { kind: "commit"; sha: string };

type FileTarget = { ref: BrowseRef; path: string; lines?: BrowseLineRange };
export type BrowseTarget =
  | { kind: "repo" }
  | { kind: "issue"; number: number }
  | { kind: "pr"; number: number }
  | { kind: "compare"; base: string; head: string }
  | { kind: "commit"; sha: string }
  | { kind: "directory"; ref: BrowseRef; path: string }
  | ({ kind: "file" } & FileTarget)
  | ({ kind: "history" } & FileTarget)
  | ({ kind: "blame" } & FileTarget);

interface BrowseResolution {
  target: BrowseTarget;
  warning?: string;
}

interface BrowseRevision {
  ref: BrowseRef;
  tree: string;
  warning?: string;
}

async function commitWarning(repository: BrowseRepository, remote: BrowseRemote, sha: string) {
  if (await repository.containsCommit({ remote: remote.name, sha })) return undefined;
  return "No local remote-tracking branch contains this commit. The link may not work.";
}

/**
 * Prefer branches on the selected remote, but evaluate revision expressions
 * like HEAD~2 locally, never relative to the remote's symbolic HEAD.
 */
async function explicitRevision(
  repository: BrowseRepository,
  remote: BrowseRemote,
  revision: string,
  pin = false,
): Promise<BrowseRevision> {
  const branchName =
    revision !== "HEAD" && !revision.startsWith("refs/") && !/[~^:]|@\{/u.test(revision);
  if (branchName) {
    const tree = await repository.resolveRevision(`refs/remotes/${remote.name}/${revision}`);
    if (tree) {
      const ref: BrowseRef = pin
        ? { kind: "commit", sha: tree }
        : { kind: "branch", name: revision };
      return { ref, tree };
    }
  }
  const sha = await repository.resolveRevision(revision);
  if (!sha) throw new GitBrowseError(`Unknown Git revision: ${revision}`);
  const warning = await commitWarning(repository, remote, sha);
  return { ref: { kind: "commit", sha }, tree: sha, warning };
}

async function compareRevisions(
  repository: BrowseRepository,
  remote: BrowseRemote,
  request: Extract<BrowseRequest, { kind: "compare" }>,
): Promise<BrowseResolution> {
  const [base, head] = await Promise.all([
    explicitRevision(repository, remote, request.base),
    explicitRevision(repository, remote, request.head),
  ]);
  return {
    target: {
      kind: "compare",
      base: base.ref.kind === "branch" ? base.ref.name : base.tree,
      head: head.ref.kind === "branch" ? head.ref.name : head.tree,
    },
    warning: base.warning ?? head.warning,
  };
}

async function currentRevision(
  repository: BrowseRepository,
  remote: BrowseRemote,
  request: BrowseRequest,
): Promise<BrowseRevision | undefined> {
  if (request.permalink || !remote.branch) return explicitRevision(repository, remote, "HEAD");
  const tracking = `refs/remotes/${remote.name}/${remote.branch}`;
  const tree = await repository.resolveRevision(tracking);
  if (tree) return { ref: { kind: "branch", name: remote.branch }, tree };
  if (request.kind === "current") return undefined;

  const fallback = await repository.defaultBranch(remote.name);
  const defaultTree =
    fallback && (await repository.resolveRevision(`refs/remotes/${remote.name}/${fallback}`));
  if (fallback && defaultTree) {
    return {
      ref: { kind: "branch", name: fallback },
      tree: defaultTree,
      warning: `No remote-tracking branch for ${remote.branch}. Using ${fallback} instead.`,
    };
  }
  return {
    ref: { kind: "branch", name: "HEAD" },
    tree: "HEAD",
    warning: `Cannot verify the default branch on ${remote.name}. Checking paths against local HEAD instead.`,
  };
}

export async function resolveBrowseTarget(
  repository: BrowseRepository,
  remote: BrowseRemote,
  request: BrowseRequest,
  chooseFile: (files: string[]) => Promise<string | undefined>,
): Promise<BrowseResolution | undefined> {
  switch (request.kind) {
    case "repo":
      return { target: { kind: "repo" } };
    case "issue":
    case "pr":
      return { target: { kind: request.kind, number: request.number } };
    case "compare":
      return compareRevisions(repository, remote, request);
  }

  const revision = request.revision
    ? await explicitRevision(repository, remote, request.revision, request.permalink)
    : await currentRevision(repository, remote, request);
  if (!revision) {
    return {
      target: { kind: "repo" },
      warning: "The branch is not on the selected remote. Showing the repository instead.",
    };
  }
  const { ref, tree, warning } = revision;
  if (request.kind === "current") return { target: { kind: "directory", path: "", ref }, warning };

  let value: string;
  if (request.kind === "pick") {
    const files = await repository.listFiles(tree);
    if (!files.length)
      throw new GitBrowseError("No tracked files in this directory at the selected revision.");
    const selected = await chooseFile(files);
    if (!selected) return undefined;
    value = selected;
  } else {
    value = request.value;
  }
  const lines = request.kind === "pick" ? undefined : request.lines;
  const entry = await repository.pathAtRevision({ value, tree });
  if (entry?.kind === "file") {
    const kind = request.kind === "history" || request.kind === "blame" ? request.kind : "file";
    const lineWarning = lines && (await repository.checkLines(tree, entry.path, lines.end));
    return {
      target: { kind, path: entry.path, ref, lines },
      warning: [warning, lineWarning].filter(Boolean).join(" ") || undefined,
    };
  }
  if (request.kind === "history" || request.kind === "blame" || request.kind === "pick") {
    throw new GitBrowseError(`Expected a tracked file at the selected revision: ${value}`);
  }
  if (entry) {
    if (lines) throw new GitBrowseError("Only files support line numbers.");
    return { target: { ...entry, ref }, warning };
  }
  const label = ref.kind === "branch" ? `${remote.name}/${ref.name}` : "the selected revision";
  if (request.revision || lines) throw new GitBrowseError(`Path not found at ${label}: ${value}`);

  // Never reinterpret a local-only path as a commit with the same name.
  const sha = await repository.resolveRevision(value);
  if (
    ref.kind === "branch" &&
    tree !== "HEAD" &&
    (await repository.pathAtRevision({ value, tree: "HEAD" }))
  ) {
    throw new GitBrowseError(
      `Path not found at ${label}: ${value}. Use --permalink to link to your local commit.`,
    );
  }
  if (!sha) throw new GitBrowseError(`Expected a path at ${label} or a valid Git revision.`);
  return { target: { kind: "commit", sha }, warning: await commitWarning(repository, remote, sha) };
}
