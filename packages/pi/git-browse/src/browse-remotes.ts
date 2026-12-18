import { type BrowseRepository, GitBrowseError } from "./browse-repository.ts";

export interface BrowseRemote {
  name: string;
  home: URL;
  branch?: string;
}

export type ChooseBrowseRemote = (names: string[]) => Promise<string | undefined>;

function parseRemoteAddress(raw: string) {
  if (/^(?:https?|git|git\+ssh|ssh\+git|ssh):\/\//iu.test(raw)) return URL.parse(raw);
  if (raw.includes("://")) return null;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):\/?(.+)$/u.exec(raw);
  if (!scp || scp[1]?.length === 1) return null;
  return URL.parse(`ssh://${scp[1]}/${scp[2]}`);
}

/**
 * Strip credentials, query strings and SSH ports before displaying a remote.
 */
export async function browseRemoteUrl(raw: string, sshHostname: BrowseRepository["sshHostname"]) {
  const address = parseRemoteAddress(raw);
  if (!address?.hostname || address.hostname.startsWith("-")) return undefined;
  const path = address.pathname.replace(/\/+$/u, "").replace(/\.git$/u, "");
  if (!path || path === "/") return undefined;
  if (address.protocol.startsWith("http")) return new URL(address.origin + path);

  let host = address.hostname;
  if (address.protocol.includes("ssh") && /^[\w-]+$/u.test(host)) {
    host = (await sshHostname(host)) ?? host;
  }
  if (host === "ssh.dev.azure.com") {
    const parts = /^\/v3\/([^/]+)\/([^/]+)\/([^/]+)$/u.exec(path);
    if (!parts) return undefined;
    const [, organization, project, repository] = parts;
    return new URL(`https://dev.azure.com/${organization}/${project}/_git/${repository}`);
  }
  return new URL(`https://${host}${path}`);
}

/**
 * Prefer the push remote, upstream, then origin. An empty selection means cancellation.
 */
export async function selectBrowseRemote(
  repository: BrowseRepository,
  choose: ChooseBrowseRemote,
  requested?: string,
): Promise<BrowseRemote | undefined> {
  const remotes = new Map<string, URL>();
  for (const [name, raw] of await repository.remoteUrls()) {
    if (requested && requested !== name) continue;
    const home = await browseRemoteUrl(raw, repository.sshHostname);
    if (home) remotes.set(name, home);
  }
  if (requested && !remotes.has(requested)) {
    throw new GitBrowseError(`Unknown Git remote or missing web address: ${requested}`);
  }
  if (!remotes.size) throw new GitBrowseError("No Git remote has a web address.");

  const branch = await repository.currentBranch();
  const priorities = [branch?.pushRemote, branch?.upstreamRemote, "origin"];
  const preferred = priorities.find((name) => name && remotes.has(name));
  const names = [...remotes.keys()];
  const name = preferred ?? (names.length === 1 ? names[0] : await choose(names));
  if (!name) return undefined;
  const home = remotes.get(name);
  if (!home) return undefined;
  const upstream = branch?.upstreamRemote === name ? branch.upstreamBranch : undefined;
  return { name, home, branch: upstream || branch?.name };
}
