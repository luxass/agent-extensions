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
  return [
    worktree.current && "current",
    worktree.primary && "primary",
    worktree.locked && "locked",
    worktree.prunable && "missing",
    worktree.status,
  ]
    .filter(Boolean)
    .join(" · ");
}

export class WorktreeList {
  private all: GitWorktree[] = [];
  visible: GitWorktree[] = [];
  index = 0;
  query = "";

  refresh(worktrees: GitWorktree[]) {
    const selectedPath = this.selected?.path;
    this.all = worktrees;
    this.filter(this.query);
    this.index = Math.max(
      0,
      this.visible.findIndex((tree) => tree.path === selectedPath),
    );
  }

  get selected() {
    return this.visible[this.index];
  }

  move(delta: number) {
    this.index = Math.max(0, Math.min(this.index + delta, this.visible.length - 1));
  }

  filter(query: string) {
    this.query = query;
    const search = query.trim().toLowerCase();
    this.visible = this.all.filter((tree) =>
      [worktreeBranchLabel(tree), tree.path, worktreeStatusLabel(tree)].some((value) =>
        value.toLowerCase().includes(search),
      ),
    );
    this.index = 0;
  }
}
