import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { GistExplorer } from "./explorer.ts";
import { runGh } from "./gh.ts";
import { GistClient } from "./gists.ts";
import { runViewerRequest } from "./requests.ts";
import { createViewState } from "./ui/view-state.ts";
import { showGistViewer } from "./ui/viewer.ts";

/** `/gists`: browse, read, and change the signed-in user's GitHub gists through the GitHub CLI. */
export default function githubGist(pi: ExtensionAPI): void {
  const client = new GistClient(runGh);
  // The lists and the loaded gists stay for the session, so /gists opens at once the next time.
  const explorer = new GistExplorer(client);

  pi.registerCommand("gists", {
    description: "Browse, read, and edit your GitHub gists",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/gists needs the interactive terminal.", "warning");
        return;
      }
      if (!explorer.owned && !explorer.loading) void explorer.load();
      // An old search could hide every gist, so each /gists starts without one. Reopening after a
      // dialog below keeps it.
      explorer.setQuery("");
      const view = createViewState();
      // The viewer closes for each Pi dialog and opens again in the same state.
      for (;;) {
        const request = await showGistViewer(ctx, explorer, client, view);
        if (!request) return;
        await runViewerRequest(ctx.ui, explorer, view, request);
      }
    },
  });
}
