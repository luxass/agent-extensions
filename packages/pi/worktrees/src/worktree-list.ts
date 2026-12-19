import type { GitWorktree } from "./git-worktrees.ts";

export function escapeWorktreeDisplayText(text: string): string {
  // Paths can contain line breaks or terminal control characters. Display them, never interpret them.
  return text.replace(/[\\\p{Cc}\p{Bidi_Control}]/gu, (character) => {
    if (character === "\\") return "\\\\";
    return `\\u{${character.codePointAt(0)?.toString(16)}}`;
  });
}

export function worktreeBranchLabel(worktree: GitWorktree) {
  return escapeWorktreeDisplayText(worktree.branch ?? `detached ${worktree.head.slice(0, 12)}`);
}

export function worktreeStatusLabel(worktree: GitWorktree) {
  const changes = worktree.changes;
  const ignoredOnly = changes && changes.ignored > 0 && changes.total === changes.ignored;
  return [
    worktree.current && "current",
    worktree.primary && "primary",
    worktree.locked && "locked",
    worktree.prunable && "missing",
    changes?.ignored && "ignored",
    !ignoredOnly && worktree.status,
  ]
    .filter(Boolean)
    .join(" · ");
}

export class WorktreeList {
  private all: GitWorktree[] = [];
  visible: GitWorktree[] = [];
  index = 0;
  query = "";

  private preferredPath?: string;

  refresh(worktrees: GitWorktree[]) {
    this.preferredPath = this.selected?.path;
    this.replaceRows(worktrees);
  }

  updateStatus(tree: GitWorktree) {
    this.replaceRows(this.all.map((row) => (row.path === tree.path ? tree : row)));
  }

  private replaceRows(worktrees: GitWorktree[]) {
    const selectedPath = this.preferredPath ?? this.selected?.path;
    this.all = worktrees;
    this.applyFilter();
    const index = this.visible.findIndex((tree) => tree.path === selectedPath);
    this.index = Math.max(0, index);
    if (index >= 0) this.preferredPath = undefined;
  }

  get selected() {
    return this.visible[this.index];
  }

  move(delta: number) {
    this.preferredPath = undefined;
    this.index = Math.max(0, Math.min(this.index + delta, this.visible.length - 1));
  }

  filter(query: string) {
    this.query = query;
    this.preferredPath = undefined;
    this.applyFilter();
  }

  private applyFilter() {
    const search = this.query.trim().toLowerCase();
    this.visible = this.all.filter((tree) =>
      [worktreeBranchLabel(tree), tree.path, worktreeStatusLabel(tree)].some((value) =>
        value.toLowerCase().includes(search),
      ),
    );
    this.index = 0;
  }
}
