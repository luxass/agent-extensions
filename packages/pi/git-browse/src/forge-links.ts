import type { BrowseLineRange } from "./browse-arguments.ts";
import { GitBrowseError } from "./browse-repository.ts";
import type { BrowseTarget } from "./browse-target.ts";

interface ForgeLink {
  url: string;
  warning?: string;
}

function identifyForge(host: string) {
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return "azure";
  if (host === "bitbucket.org") return "bitbucket";
  if (host === "git.sr.ht") return "sourcehut";
  if (host === "codeberg.org" || /^(?:gitea|forgejo)\./u.test(host)) return "gitea";
  const labels = host.split(".");
  if (labels.includes("gitlab")) return "gitlab";
  if (labels.includes("github")) return "github";
  return undefined;
}

function encodeSegments(value: string) {
  return value.split("/").map(encodeURIComponent).join("/");
}

function lineAnchor(lines: BrowseLineRange | undefined, prefix = "#L", separator = "-L") {
  if (!lines) return "";
  const { start, end } = lines;
  return start === end ? `${prefix}${start}` : `${prefix}${start}${separator}${end}`;
}

function repositoryActionLink(
  home: URL,
  forge: ReturnType<typeof identifyForge>,
  target: Extract<BrowseTarget, { kind: "issue" | "pr" | "compare" | "history" | "blame" }>,
): ForgeLink {
  if (forge !== "github" && forge !== "gitlab" && forge !== "gitea") {
    throw new GitBrowseError(
      `Unsupported Git Browse action on this host: ${target.kind} on ${home.hostname}.`,
    );
  }
  const base = forge === "gitlab" ? `${home.href}/-` : home.href;
  switch (target.kind) {
    case "issue":
      return { url: `${base}/issues/${target.number}` };
    case "pr": {
      const route = { github: "pull", gitlab: "merge_requests", gitea: "pulls" }[forge];
      return { url: `${base}/${route}/${target.number}` };
    }
    case "compare":
      return {
        url: `${base}/compare/${encodeSegments(target.base)}...${encodeSegments(target.head)}`,
      };
  }

  const { ref, path } = target;
  const revision = encodeSegments(ref.kind === "branch" ? ref.name : ref.sha);
  const refPath = forge === "gitea" ? `${ref.kind}/${revision}` : revision;
  const file = `${refPath}/${encodeSegments(path)}`;
  if (target.kind === "history") return { url: `${base}/commits/${file}` };
  const anchor = lineAnchor(target.lines, "#L", forge === "gitlab" ? "-" : "-L");
  return { url: `${base}/blame/${file}${anchor}` };
}

function azureLink(home: URL, target: Extract<BrowseTarget, { kind: "file" | "directory" }>) {
  const { ref, path } = target;
  const version = ref.kind === "branch" ? `GB${ref.name}` : `GC${ref.sha}`;
  const query = new URLSearchParams({ version });
  if (path) query.set("path", `/${path}`);
  if (target.kind === "file" && target.lines) {
    // Azure DevOps treats the end line as exclusive.
    query.set("line", String(target.lines.start));
    query.set("lineEnd", String(target.lines.end + 1));
  }
  return { url: `${home.href}?${query.toString()}` };
}

/**
 * The home URL is the repository's web address, without a trailing slash.
 * A warning explains when the host cannot represent the full target.
 */
export function buildForgeLink(home: URL, target: BrowseTarget): ForgeLink {
  if (target.kind === "repo") return { url: home.href };
  const forge = identifyForge(home.hostname);
  if (target.kind !== "commit" && target.kind !== "directory" && target.kind !== "file") {
    return repositoryActionLink(home, forge, target);
  }
  if (!forge) {
    return { url: home.href, warning: "Unknown Git host. Showing the repository instead." };
  }

  const base = forge === "gitlab" ? `${home.href}/-` : home.href;
  if (target.kind === "commit") {
    const route = forge === "bitbucket" ? "commits" : "commit";
    return { url: `${base}/${route}/${target.sha}` };
  }
  if (forge === "azure") return azureLink(home, target);

  const { ref, path } = target;
  const revision = encodeSegments(ref.kind === "branch" ? ref.name : ref.sha);
  const suffix = path ? `/${encodeSegments(path)}` : "";
  const lines = target.kind === "file" ? target.lines : undefined;
  switch (forge) {
    case "github":
    case "gitlab": {
      const route = target.kind === "file" ? "blob" : "tree";
      const anchor = lineAnchor(lines, "#L", forge === "gitlab" ? "-" : "-L");
      return { url: `${base}/${route}/${revision}${suffix}${anchor}` };
    }
    case "gitea":
      return { url: `${base}/src/${ref.kind}/${revision}${suffix}${lineAnchor(lines)}` };
    case "bitbucket":
      return { url: `${base}/src/${revision}${suffix}${lineAnchor(lines, "#lines-", ":")}` };
    case "sourcehut": {
      const item = path ? `/item${suffix}` : "";
      const url = `${base}/tree/${revision}${item}${lines ? `#L${lines.start}` : ""}`;
      if (lines && lines.start !== lines.end) {
        return { url, warning: "SourceHut links to the first line only." };
      }
      return { url };
    }
    default:
      throw new Error("Missing Git Browse link builder.");
  }
}
