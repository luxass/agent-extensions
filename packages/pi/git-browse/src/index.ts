import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { createBrowseCompletions } from "./browse-completions.ts";
import { GitBrowseError } from "./browse-repository.ts";
import { planGitBrowse } from "./git-browse.ts";
import { deliverBrowseLink } from "./link-delivery.ts";

export default function gitBrowse(pi: ExtensionAPI) {
  let complete: ReturnType<typeof createBrowseCompletions> | undefined;
  pi.on("session_start", (_event, ctx) => {
    complete = createBrowseCompletions((command, args) =>
      pi.exec(command, args, { cwd: ctx.cwd, timeout: 2000, maxBuffer: 8 * 1024 * 1024 }),
    );
  });

  pi.registerCommand("gitbrowse", {
    description:
      "Browse Git: path[:lines], repo, pick, compare, history, blame, issue, pr. Options: --remote --ref --copy --markdown --permalink",
    getArgumentCompletions: (prefix) => complete?.(prefix) ?? null,
    async handler(input, ctx) {
      if (ctx.mode !== "tui") return;
      const run = (command: string, args: string[]) =>
        pi.exec(command, args, { cwd: ctx.cwd, timeout: 5000 });
      try {
        const plan = await planGitBrowse(input, run, {
          chooseRemote: (names) => ctx.ui.select("Choose a Git remote", names),
          async chooseFile(files) {
            const filter = await ctx.ui.input(
              "Find a tracked file",
              "Part of a path, or Enter for all files",
            );
            if (filter === undefined) return undefined;
            const search = filter.trim().toLowerCase();
            const matches = files.filter((path) => path.toLowerCase().includes(search));
            if (!matches.length) throw new GitBrowseError(`No tracked files match: ${filter}`);
            return ctx.ui.select("Choose a file", matches);
          },
        });
        if (!plan) return;
        const action = await deliverBrowseLink(plan, {
          env: process.env,
          copy: copyToClipboard,
          async open(url) {
            const opener = process.platform === "darwin" ? "open" : "xdg-open";
            const result = await run(opener, [url]);
            return result.code === 0;
          },
        });
        const message = [action.message, ...plan.warnings].join("\n");
        ctx.ui.notify(message, plan.warnings.length || action.failed ? "warning" : "info");
      } catch (error) {
        if (!(error instanceof GitBrowseError)) throw error;
        ctx.ui.notify(error.message, "error");
      }
    },
  });
}
