import assert from "node:assert/strict";
import { test } from "node:test";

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

test("host-specific file links encode path characters and line ranges", () => {
  const routes = new Map([
    ["github.com", "blob/main/a%20%23b#L2-L4"],
    ["gitlab.example.org", "-/blob/main/a%20%23b#L2-4"],
    ["bitbucket.org", "src/main/a%20%23b#lines-2:4"],
    ["codeberg.org", "src/branch/main/a%20%23b#L2-L4"],
    ["git.sr.ht", "tree/main/item/a%20%23b#L2"],
  ]);
  for (const [host, expected] of routes) {
    const home = new URL(`https://${host}/owner/repo`);
    assert.equal(buildForgeLink(home, file).url, `${home.href}/${expected}`);
  }
});

test("directory links preserve branch and path separators without a trailing slash at the root", () => {
  const home = new URL("https://github.example.org/org/project");
  const ref: BrowseRef = { kind: "branch", name: "feat/issue#2" };
  const root = { kind: "directory", path: "", ref } as const;
  assert.equal(buildForgeLink(home, root).url, `${home.href}/tree/feat/issue%232`);
  assert.equal(
    buildForgeLink(home, { ...root, path: "src/my files" }).url,
    `${home.href}/tree/feat/issue%232/src/my%20files`,
  );
});

test("commit pages use the host's commit route", () => {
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
    assert.deepEqual(link, { url: `${home.href}/${route}/abc123` });
  }
});

test("Forgejo and Gitea distinguish pinned files from commit pages", () => {
  for (const host of ["forgejo.example.org", "gitea.example.org", "codeberg.org"]) {
    const home = new URL(`https://${host}/owner/repo`);
    const ref: BrowseRef = { kind: "commit", sha: "abc123" };
    assert.equal(buildForgeLink(home, ref).url, `${home.href}/commit/abc123`);
    assert.equal(
      buildForgeLink(home, { ...file, ref }).url,
      `${home.href}/src/commit/abc123/a%20%23b#L2-L4`,
    );
  }
});

test("Azure DevOps uses an exclusive end line and encodes the version and path once", () => {
  const home = new URL("https://dev.azure.com/org/project/_git/repo");
  assert.equal(
    buildForgeLink(home, file).url,
    `${home.href}?version=GBmain&path=%2Fa+%23b&line=2&lineEnd=5`,
  );
  const ref: BrowseRef = { kind: "commit", sha: "abc123" };
  assert.equal(
    buildForgeLink(home, { kind: "directory", ref, path: "" }).url,
    `${home.href}?version=GCabc123`,
  );
});

test("SourceHut warns for ranges but not for single lines", () => {
  const home = new URL("https://git.sr.ht/~owner/project");
  const url = `${home.href}/tree/main/item/a%20%23b#L2`;
  assert.deepEqual(buildForgeLink(home, file), {
    url,
    warning: "SourceHut links to the first line only.",
  });
  assert.deepEqual(buildForgeLink(home, { ...file, lines: { start: 2, end: 2 } }), { url });
});

test("issue and pull request links follow each host's numbering routes", () => {
  for (const [host, issue, pr] of [
    ["github.com", "issues/12", "pull/34"],
    ["gitlab.example.org", "-/issues/12", "-/merge_requests/34"],
    ["codeberg.org", "issues/12", "pulls/34"],
    ["gitea.example.org", "issues/12", "pulls/34"],
    ["forgejo.example.org", "issues/12", "pulls/34"],
  ] as const) {
    const home = new URL(`https://${host}/owner/project`);
    assert.deepEqual(buildForgeLink(home, { kind: "issue", number: 12 }), {
      url: `${home.href}/${issue}`,
    });
    assert.deepEqual(buildForgeLink(home, { kind: "pr", number: 34 }), {
      url: `${home.href}/${pr}`,
    });
  }
});

test("comparisons preserve base...head order and encode the two refs independently", () => {
  const target = { kind: "compare", base: "release/v1+2", head: "fix/bug#12" } as const;
  for (const host of ["github.com", "gitlab.com", "codeberg.org"]) {
    const home = new URL(`https://${host}/org/repo`);
    const prefix = host === "gitlab.com" ? "-/" : "";
    assert.deepEqual(buildForgeLink(home, target), {
      url: `${home.href}/${prefix}compare/release/v1%2B2...fix/bug%2312`,
    });
  }
});

test("file history and blame use host-specific branch and commit routes", () => {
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
    assert.deepEqual(buildForgeLink(home, { kind: "history", path, ref: branch }), {
      url: `${home.href}/${history}`,
    });
    assert.deepEqual(
      buildForgeLink(home, { kind: "blame", path, ref: commit, lines: file.lines }),
      { url: `${home.href}/${blame}` },
    );
  }
});

test("unsupported actions never silently open the repository or a regular file", () => {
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
      assert.throws(() => buildForgeLink(home, target), GitBrowseError);
    }
  }
});

test("an unknown host warns only when falling back from a more specific target", () => {
  const home = new URL("https://notgithub.example.org/org/repo");
  assert.deepEqual(buildForgeLink(home, file), {
    url: home.href,
    warning: "Unknown Git host. Showing the repository instead.",
  });
  assert.deepEqual(buildForgeLink(home, { kind: "repo" }), { url: home.href });
});
