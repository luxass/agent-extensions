import { parseBrowseRequest } from "./browse-arguments.ts";
import { type ChooseBrowseRemote, selectBrowseRemote } from "./browse-remotes.ts";
import { type BrowseCommandRunner, createBrowseRepository } from "./browse-repository.ts";
import { type BrowseTarget, resolveBrowseTarget } from "./browse-target.ts";
import { buildForgeLink } from "./forge-links.ts";
import { formatBrowseMarkdown } from "./link-delivery.ts";

interface BrowsePicker {
  chooseRemote: ChooseBrowseRemote;
  chooseFile: (files: string[]) => Promise<string | undefined>;
}

/**
 * Resolve the link without opening a browser or touching the clipboard.
 * Cancelling either picker returns no plan.
 */
export async function planGitBrowse(input: string, run: BrowseCommandRunner, picker: BrowsePicker) {
  const request = parseBrowseRequest(input);
  const repository = createBrowseRepository(run);
  await repository.requireWorkTree();
  const remote = await selectBrowseRemote(repository, picker.chooseRemote, request.remote);
  if (!remote) return undefined;

  const resolution = await resolveBrowseTarget(repository, remote, request, picker.chooseFile);
  if (!resolution) return undefined;
  const link = buildForgeLink(remote.home, resolution.target);
  const warnings = [resolution.warning, link.warning].filter((warning) => warning !== undefined);
  const plan = { url: link.url, copy: request.copy, warnings };
  if (!request.markdown) return plan;

  const target: BrowseTarget = link.url === remote.home.href ? { kind: "repo" } : resolution.target;
  return { ...plan, clipboardText: formatBrowseMarkdown(link.url, target) };
}
