import { parseBrowseRequest } from "./browse-arguments.ts";
import { type ChooseBrowseRemote, selectBrowseRemote } from "./browse-remotes.ts";
import { type BrowseCommandRunner, createBrowseRepository } from "./browse-repository.ts";
import { resolveBrowseTarget } from "./browse-target.ts";
import { buildForgeLink } from "./forge-links.ts";

/**
 * Resolve the link without opening a browser or touching the clipboard.
 * Cancelling the remote picker returns no plan.
 */
export async function planGitBrowse(
  input: string,
  run: BrowseCommandRunner,
  choose: ChooseBrowseRemote,
) {
  const request = parseBrowseRequest(input);
  const repository = createBrowseRepository(run);
  await repository.requireWorkTree();
  const remote = await selectBrowseRemote(repository, choose);
  if (!remote) return undefined;

  const resolution = await resolveBrowseTarget(repository, remote, request);
  const link = buildForgeLink(remote.home, resolution.target);
  const warnings = [resolution.warning, link.warning].filter((warning) => warning !== undefined);
  return { url: link.url, copy: request.copy, warnings };
}
