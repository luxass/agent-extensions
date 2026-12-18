import assert from "node:assert/strict";
import { test } from "node:test";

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

test("an unknown host warns only when falling back from a more specific target", () => {
  const home = new URL("https://notgithub.example.org/org/repo");
  assert.deepEqual(buildForgeLink(home, file), {
    url: home.href,
    warning: "Unknown Git host. Showing the repository instead.",
  });
  assert.deepEqual(buildForgeLink(home, { kind: "repo" }), { url: home.href });
});
