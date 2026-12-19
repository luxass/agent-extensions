import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { runWorktreeManager } from "./worktree-command.ts";

export default function piWorktreesExtension(pi: ExtensionAPI) {
  let open = false;
  pi.registerCommand("worktrees", {
    description: "Search Git worktrees, create checkouts, and manage local branches",
    async handler(_args, ctx) {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/worktrees requires Pi's interactive terminal.", "error");
        return;
      }
      if (open) return;
      open = true;
      try {
        await ctx.waitForIdle();
        await runWorktreeManager(ctx, (...args) => pi.exec(...args));
      } finally {
        open = false;
      }
    },
  });
}
