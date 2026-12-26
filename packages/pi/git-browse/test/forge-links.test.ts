import { expect, it } from "vitest";

import { GitBrowseError } from "../src/browse-repository.ts";
import type { BrowseRef, BrowseTarget } from "../src/browse-target.ts";
import { buildForgeLink } from "../src/forge-links.ts";

const main: BrowseRef = { kind: "branch", name: "main" };
const file = {
  kind: "file",
  ref: main,
  path: "a #b",
  lines: { start: 2, end: 4 },
} satisfies BrowseTarget;

it("host-specific file links encode path characters and line ranges", () => {
  const routes = new Map([
    ["github.com", "blob/main/a%20%23b#L2-L4"],
    ["gitlab.example.org", "-/blob/main/a%20%23b#L2-4"],
    ["bitbucket.org", "src/main/a%20%23b#lines-2:4"],
    ["codeberg.org", "src/branch/main/a%20%23b#L2-L4"],
    ["git.sr.ht", "tree/main/item/a%20%23b#L2"],
  ]);
  for (const [host, expected] of routes) {
    const home = new URL(`https://${host}/owner/repo`);
    expect(buildForgeLink(home, file).url).toBe(`${home.href}/${expected}`);
  }
});

it("directory links preserve branch and path separators without a trailing slash at the root", () => {
  const home = new URL("https://github.example.org/org/project");
  const ref: BrowseRef = { kind: "branch", name: "feat/issue#2" };
  const root = { kind: "directory", path: "", ref } as const;
  expect(buildForgeLink(home, root).url).toBe(`${home.href}/tree/feat/issue%232`);
  expect(buildForgeLink(home, { ...root, path: "src/my files" }).url).toBe(
    `${home.href}/tree/feat/issue%232/src/my%20files`,
  );
});

it("commit pages use the host's commit route", () => {
  const routes = new Map([
    ["github.com", "commit"],
    ["gitlab.com", "-/commit"],
    ["bitbucket.org", "commits"],
    ["git.sr.ht", "commit"],
    ["dev.azure.com", "commit"],
  ]);
  for (const [host, route] of routes) {
    const home = new URL(`https://${host}/owner/repo`);
    const link = buildForgeLink(home, { kind: "commit", sha: "abc123" });
    expect(link).toStrictEqual({ url: `${home.href}/${route}/abc123` });
  }
});

it("Forgejo and Gitea distinguish pinned files from commit pages", () => {
  for (const host of ["forgejo.example.org", "gitea.example.org", "codeberg.org"]) {
    const home = new URL(`https://${host}/owner/repo`);
    const ref: BrowseRef = { kind: "commit", sha: "abc123" };
    expect(buildForgeLink(home, ref).url).toBe(`${home.href}/commit/abc123`);
    expect(buildForgeLink(home, { ...file, ref }).url).toBe(
      `${home.href}/src/commit/abc123/a%20%23b#L2-L4`,
    );
  }
});

it("Azure DevOps uses an exclusive end line and encodes the version and path once", () => {
  const home = new URL("https://dev.azure.com/org/project/_git/repo");
  expect(buildForgeLink(home, file).url).toBe(
    `${home.href}?version=GBmain&path=%2Fa+%23b&line=2&lineEnd=5`,
  );
  const ref: BrowseRef = { kind: "commit", sha: "abc123" };
  expect(buildForgeLink(home, { kind: "directory", ref, path: "" }).url).toBe(
    `${home.href}?version=GCabc123`,
  );
});

it("SourceHut warns for ranges but not for single lines", () => {
  const home = new URL("https://git.sr.ht/~owner/project");
  const url = `${home.href}/tree/main/item/a%20%23b#L2`;
  expect(buildForgeLink(home, file)).toStrictEqual({
    url,
    warning: "SourceHut links to the first line only.",
  });
  expect(buildForgeLink(home, { ...file, lines: { start: 2, end: 2 } })).toStrictEqual({ url });
});

it("issue and pull request links follow each host's numbering routes", () => {
  for (const [host, issue, pr] of [
    ["github.com", "issues/12", "pull/34"],
    ["gitlab.example.org", "-/issues/12", "-/merge_requests/34"],
    ["codeberg.org", "issues/12", "pulls/34"],
    ["gitea.example.org", "issues/12", "pulls/34"],
    ["forgejo.example.org", "issues/12", "pulls/34"],
  ] as const) {
    const home = new URL(`https://${host}/owner/project`);
    expect(buildForgeLink(home, { kind: "issue", number: 12 })).toStrictEqual({
      url: `${home.href}/${issue}`,
    });
    expect(buildForgeLink(home, { kind: "pr", number: 34 })).toStrictEqual({
      url: `${home.href}/${pr}`,
    });
  }
});

it("comparisons preserve base...head order and encode the two refs independently", () => {
  const target = { kind: "compare", base: "release/v1+2", head: "fix/bug#12" } as const;
  for (const host of ["github.com", "gitlab.com", "codeberg.org"]) {
    const home = new URL(`https://${host}/org/repo`);
    const prefix = host === "gitlab.com" ? "-/" : "";
    expect(buildForgeLink(home, target)).toStrictEqual({
      url: `${home.href}/${prefix}compare/release/v1%2B2...fix/bug%2312`,
    });
  }
});

it("file history and blame use host-specific branch and commit routes", () => {
  for (const [host, history, blame] of [
    ["github.com", "commits/feat/new/src/a%20%23b", "blame/abc123/src/a%20%23b#L2-L4"],
    ["gitlab.com", "-/commits/feat/new/src/a%20%23b", "-/blame/abc123/src/a%20%23b#L2-4"],
    [
      "codeberg.org",
      "commits/branch/feat/new/src/a%20%23b",
      "blame/commit/abc123/src/a%20%23b#L2-L4",
    ],
  ] as const) {
    const home = new URL(`https://${host}/org/repo`);
    const path = "src/a #b";
    const branch: BrowseRef = { kind: "branch", name: "feat/new" };
    const commit: BrowseRef = { kind: "commit", sha: "abc123" };
    expect(buildForgeLink(home, { kind: "history", path, ref: branch })).toStrictEqual({
      url: `${home.href}/${history}`,
    });
    expect(
      buildForgeLink(home, { kind: "blame", path, ref: commit, lines: file.lines }),
    ).toStrictEqual({ url: `${home.href}/${blame}` });
  }
});

it("unsupported actions never silently open the repository or a regular file", () => {
  const targets: BrowseTarget[] = [
    { kind: "issue", number: 1 },
    { kind: "pr", number: 2 },
    { kind: "compare", base: "main", head: "topic" },
    { kind: "history", ref: main, path: "test.ts" },
    { kind: "blame", ref: main, path: "test.ts" },
  ];
  for (const host of ["git.sr.ht", "dev.azure.com", "bitbucket.org", "git.example.org"]) {
    const home = new URL(`https://${host}/org/repo`);
    for (const target of targets) {
      expect(() => buildForgeLink(home, target)).toThrow(GitBrowseError);
    }
  }
});

it("an unknown host warns only when falling back from a more specific target", () => {
  const home = new URL("https://notgithub.example.org/org/repo");
  expect(buildForgeLink(home, file)).toStrictEqual({
    url: home.href,
    warning: "Unknown Git host. Showing the repository instead.",
  });
  expect(buildForgeLink(home, { kind: "repo" })).toStrictEqual({ url: home.href });
});
