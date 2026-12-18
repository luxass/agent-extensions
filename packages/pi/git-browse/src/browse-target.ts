import type { BrowseLineRange, BrowseRequest } from "./browse-arguments.ts";
import type { BrowseRemote } from "./browse-remotes.ts";
import { type BrowseRepository, GitBrowseError } from "./browse-repository.ts";

export type BrowseRef = { kind: "branch"; name: string } | { kind: "commit"; sha: string };

export type BrowseTarget =
  | { kind: "repo" }
  | { kind: "commit"; sha: string }
  | { kind: "directory"; ref: BrowseRef; path: string }
  | { kind: "file"; ref: BrowseRef; path: string; lines?: BrowseLineRange };

interface BrowseResolution {
  target: BrowseTarget;
  warning?: string;
}

async function commitWarning(repository: BrowseRepository, remote: BrowseRemote, sha: string) {
  if (await repository.containsCommit({ remote: remote.name, sha })) return undefined;
  return "No local remote-tracking branch contains this commit. The link may not work.";
}

interface ResolvedRef {
  ref: BrowseRef;
  warning?: string;
}

async function resolveBrowseRef(
  repository: BrowseRepository,
  remote: BrowseRemote,
  request: Exclude<BrowseRequest, { kind: "repo" }>,
): Promise<ResolvedRef | undefined> {
  if (request.permalink || !remote.branch) {
    const sha = await repository.resolveRevision("HEAD");
    if (!sha) throw new GitBrowseError("The repository has no current commit.");
    const warning = await commitWarning(repository, remote, sha);
    return { ref: { kind: "commit", sha }, warning };
  }
  const tracking = `refs/remotes/${remote.name}/${remote.branch}`;
  if (await repository.resolveRevision(tracking)) {
    return { ref: { kind: "branch", name: remote.branch } };
  }
  if (request.kind === "current") return undefined;
  const fallback = (await repository.defaultBranch(remote.name)) ?? "HEAD";
  return {
    ref: { kind: "branch", name: fallback },
    warning: `No remote-tracking branch for ${remote.branch}. Using ${fallback} instead.`,
  };
}

/**
 * A path in HEAD wins over a revision with the same name.
 */
async function resolveEntry(
  repository: BrowseRepository,
  request: Exclude<BrowseRequest, { kind: "repo" }>,
) {
  if (request.kind === "current") return { kind: "directory", path: "" } as const;

  const entry = await repository.pathAtHead(request.value);
  if (entry?.kind === "file") return { ...entry, lines: request.lines };
  if (request.lines) throw new GitBrowseError("Only files support line numbers.");
  if (entry) return entry;

  const sha = await repository.resolveRevision(request.value);
  if (!sha)
    throw new GitBrowseError("Expected a file or directory in HEAD, or a valid Git revision.");
  return { kind: "commit", sha } as const;
}

export async function resolveBrowseTarget(
  repository: BrowseRepository,
  remote: BrowseRemote,
  request: BrowseRequest,
): Promise<BrowseResolution> {
  if (request.kind === "repo") return { target: { kind: "repo" } };

  const entry = await resolveEntry(repository, request);
  if (entry.kind === "commit") {
    const warning = await commitWarning(repository, remote, entry.sha);
    return { target: entry, warning };
  }

  const resolved = await resolveBrowseRef(repository, remote, request);
  if (!resolved) {
    return {
      target: { kind: "repo" },
      warning: "The branch is not on the selected remote. Showing the repository instead.",
    };
  }
  return { target: { ...entry, ref: resolved.ref }, warning: resolved.warning };
}
