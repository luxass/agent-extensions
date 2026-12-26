import { expect, it } from "vitest";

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

it("restore the selected path across refreshes and clamp navigation at both ends", () => {
  const list = new WorktreeList();
  list.refresh([main, feature]);
  list.move(1);
  const refreshed = { ...feature, status: "clean" as const };
  list.refresh([refreshed, main]);
  expect(list.index).toBe(0);
  expect(list.selected).toBe(refreshed);
  list.refresh([main, feature]);
  expect(list.selected).toBe(feature);
  list.move(20);
  expect(list.selected).toBe(feature);
  list.move(-20);
  expect(list.selected).toBe(main);
  list.move(1);
  list.refresh([main]);
  expect(list.selected).toBe(main);
});

it("filter by branch, path and status without selecting a hidden checkout", () => {
  const list = new WorktreeList();
  list.refresh([main, feature]);
  for (const search of ["SEARCH", "preview", "changed", "locked"]) {
    list.filter(search);
    expect(list.visible).toStrictEqual([feature]);
    expect(list.selected).toBe(feature);
  }
  list.refresh([main, feature]);
  expect(list.query).toBe("locked");
  expect(list.visible).toStrictEqual([feature]);
  list.filter("absent");
  list.move(1);
  expect(list.selected).toBeUndefined();
  list.filter("");
  expect(list.selected).toBe(main);
});

it("a status filter restores the selected checkout when another checkout matches first", () => {
  const list = new WorktreeList();
  const dirty = { ...main, status: "changed" as const };
  list.refresh([dirty, feature]);
  list.filter("changed");
  list.move(1);
  list.refresh([
    { ...dirty, status: "loading" },
    { ...feature, status: "loading" },
  ]);
  expect(list.visible).toHaveLength(0);
  list.updateStatus(dirty);
  expect(list.selected).toBe(dirty);
  list.updateStatus(feature);
  expect(list.selected).toBe(feature);
});

it("ignored build output alone does not appear in changed search results", () => {
  const list = new WorktreeList();
  const ignored = {
    ...feature,
    changes: { total: 3, staged: 0, modified: 0, untracked: 0, ignored: 3 },
  };
  list.refresh([ignored]);
  list.filter("changed");
  expect(list.visible).toHaveLength(0);
  list.filter("ignored");
  expect(list.selected).toBe(ignored);
});

it("display detached heads and escape terminal control characters", () => {
  expect(worktreeBranchLabel({ ...feature, branch: undefined })).toBe("detached aaaaaaaaaaaa");
  expect(escapeWorktreeDisplayText("a\n\x1b[0m")).toBe("a\\u{a}\\u{1b}[0m");
});
