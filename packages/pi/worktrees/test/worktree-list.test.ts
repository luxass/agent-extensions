import assert from "node:assert/strict";
import { test } from "node:test";

import type { GitWorktree } from "../src/git-worktrees.ts";
import {
  WorktreeList,
  escapeWorktreeDisplayText,
  worktreeBranchLabel,
} from "../src/worktree-list.ts";

const main: GitWorktree = {
  branch: "main",
  path: "/app",
  head: "a".repeat(40),
  primary: true,
  current: true,
  status: "clean",
  prunable: false,
  locked: false,
};
const feature: GitWorktree = {
  ...main,
  branch: "feat/search",
  path: "/app.worktrees/preview",
  primary: false,
  current: false,
  status: "changed",
  locked: true,
};

test("restore the selected path across refreshes and clamp navigation at both ends", () => {
  const list = new WorktreeList();
  list.refresh([main, feature]);
  list.move(1);
  list.refresh([feature, main]);
  assert.equal(list.index, 0);
  list.refresh([main, feature]);
  assert.equal(list.selected, feature);
  list.move(20);
  assert.equal(list.selected, feature);
  list.move(-20);
  assert.equal(list.selected, main);
  list.move(1);
  list.refresh([main]);
  assert.equal(list.selected, main);
});

test("filter by branch, path and status without selecting a hidden checkout", () => {
  const list = new WorktreeList();
  list.refresh([main, feature]);
  for (const search of ["SEARCH", "preview", "changed", "locked"]) {
    list.filter(search);
    assert.deepEqual(list.visible, [feature]);
    assert.equal(list.selected, feature);
  }
  list.refresh([main, feature]);
  assert.equal(list.query, "locked");
  assert.deepEqual(list.visible, [feature]);
  list.filter("absent");
  list.move(1);
  assert.equal(list.selected, undefined);
  list.filter("");
  assert.equal(list.selected, main);
});

test("a status filter restores the selected checkout as results arrive out of order", () => {
  const list = new WorktreeList();
  const dirty = { ...main, status: "changed" as const };
  list.refresh([dirty, feature]);
  list.filter("changed");
  list.move(1);
  list.refresh([
    { ...dirty, status: "loading" },
    { ...feature, status: "loading" },
  ]);
  assert.equal(list.visible.length, 0);
  list.updateStatus(dirty);
  assert.equal(list.selected, dirty);
  list.updateStatus(feature);
  assert.equal(list.selected, feature);
});

test("ignored build output alone does not appear in changed search results", () => {
  const list = new WorktreeList();
  const ignored = {
    ...feature,
    changes: { total: 3, staged: 0, modified: 0, untracked: 0, ignored: 3 },
  };
  list.refresh([ignored]);
  list.filter("changed");
  assert.equal(list.visible.length, 0);
  list.filter("ignored");
  assert.equal(list.selected, ignored);
});

test("display detached heads and escape terminal control characters", () => {
  assert.equal(worktreeBranchLabel({ ...feature, branch: undefined }), "detached aaaaaaaaaaaa");
  assert.equal(escapeWorktreeDisplayText("a\n\x1b[0m"), "a\\u{a}\\u{1b}[0m");
});
