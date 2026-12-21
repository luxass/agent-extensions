import { posix } from "node:path";

/**
 * Expected command failures whose messages are safe to display in Pi.
 */
export class GitBrowseError extends Error {
  override name = "GitBrowseError";
}

interface BrowseCommandResult {
  code: number;
  stdout: string;
  killed?: boolean;
}

export type BrowseCommandRunner = (command: string, args: string[]) => Promise<BrowseCommandResult>;

export type BrowseRepository = ReturnType<typeof createBrowseRepository>;

function gitOutput(result: BrowseCommandResult, command: string) {
  if (result.killed) throw new GitBrowseError("Git stopped before the query finished.");
  if (result.code !== 0) {
    throw new GitBrowseError(`Git query failed: git ${command} (exit ${result.code}).`);
  }
  return result.stdout.replace(/\r?\n$/u, "");
}

/**
 * All queries use the runner's working directory and local Git data.
 */
export function createBrowseRepository(run: BrowseCommandRunner) {
  async function query(command: string, ...args: string[]) {
    return gitOutput(await run("git", [command, ...args]), command);
  }

  async function probeRef(command: "symbolic-ref" | "rev-parse", ...args: string[]) {
    const result = await run("git", [command, "--quiet", ...args]);
    // Only quiet ref probes use status 1 to mean a missing ref.
    if (!result.killed && result.code === 1) return undefined;
    return gitOutput(result, command);
  }

  function resolveRevision(revision: string) {
    return probeRef("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`);
  }

  async function currentBranch() {
    const head = await probeRef("symbolic-ref", "HEAD");
    if (!head) return undefined;
    const name = head.replace(/^refs\/heads\//u, "");
    const tracking = await query(
      "for-each-ref",
      "--format=%(push:remotename)%00%(upstream:remotename)%00%(upstream:remoteref)",
      head,
    );
    const [pushRemote, upstreamRemote, upstreamRef] = tracking.split("\0");
    const upstreamBranch = upstreamRef?.replace(/^refs\/heads\//u, "");
    return { name, pushRemote, upstreamRemote, upstreamBranch };
  }

  async function requireWorkTree() {
    const workTree = await run("git", ["rev-parse", "--is-inside-work-tree"]);
    if (workTree.code === 128 || workTree.stdout.trim() === "false") {
      throw new GitBrowseError("Run /gitbrowse inside a Git working tree.");
    }
    gitOutput(workTree, "rev-parse");
  }

  async function remoteUrls() {
    const names = await query("remote");
    const remotes = new Map<string, string>();
    for (const name of names.split("\n")) {
      if (!name || name.startsWith("-")) continue;
      remotes.set(name, await query("remote", "get-url", name));
    }
    return remotes;
  }

  async function sshHostname(alias: string) {
    const result = await run("ssh", ["-G", alias]).catch(() => undefined);
    if (result?.code !== 0) return undefined;
    return /^hostname\s+([\w.-]+)$/imu.exec(result.stdout)?.[1];
  }

  async function defaultBranch(remote: string) {
    const prefix = `refs/remotes/${remote}/`;
    const ref = await probeRef("symbolic-ref", `${prefix}HEAD`);
    return ref?.startsWith(prefix) ? ref.slice(prefix.length) : undefined;
  }

  async function containsCommit({ remote, sha }: { remote: string; sha: string }) {
    const match = await query(
      "for-each-ref",
      "--count=1",
      `--contains=${sha}`,
      `refs/remotes/${remote}/`,
    );
    return Boolean(match);
  }

  // Count lines inside Git so large blobs never go through Pi's output buffer.
  async function checkLines(tree: string, path: string, end: number) {
    const pathspec = `:(top,literal)${path}`;
    const count = await run("git", [
      "grep",
      "--no-color",
      "-a",
      "-c",
      "-h",
      "-e",
      "^",
      tree,
      "--",
      pathspec,
    ]);
    // With ^ every line matches. Status 1 means the blob is empty.
    const total = !count.killed && count.code === 1 ? 0 : Number(gitOutput(count, "grep"));
    if (end > total) {
      throw new GitBrowseError(
        `${path} has only ${total} ${total === 1 ? "line" : "lines"} at the selected revision.`,
      );
    }
    const diff = await run("git", [
      "diff",
      "--quiet",
      "--no-ext-diff",
      "--no-textconv",
      tree,
      "--",
      pathspec,
    ]);
    if (!diff.killed && diff.code === 1) {
      return "This file differs from the working tree. Line numbers refer to the linked revision.";
    }
    gitOutput(diff, "diff");
    return undefined;
  }

  async function listFiles(tree: string) {
    const output = await query("ls-tree", "-r", "-z", "--name-only", tree);
    return output.split("\0").filter((path) => path && !/\p{Cc}/u.test(path));
  }

  async function pathAtRevision({ value, tree }: { value: string; tree: string }) {
    const prefix = await query("rev-parse", "--show-prefix");
    const path = posix.normalize(prefix + value).replace(/\/$/u, "");
    if (value.startsWith("/") || path === ".." || path.startsWith("../")) {
      throw new GitBrowseError("Use a relative path inside the repository.");
    }
    if (path === ".") return { kind: "directory", path: "" } as const;
    const entry = await query("ls-tree", "--full-tree", tree, "--", `:(literal)${path}`);
    if (!entry) return undefined;
    if (entry.split(" ")[1] === "blob") return { kind: "file", path } as const;
    return { kind: "directory", path } as const;
  }

  return {
    requireWorkTree,
    currentBranch,
    remoteUrls,
    sshHostname,
    defaultBranch,
    containsCommit,
    listFiles,
    pathAtRevision,
    checkLines,
    resolveRevision,
  };
}
