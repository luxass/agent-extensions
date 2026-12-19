import type { BrowseTarget } from "./browse-target.ts";

function markdownLabel(target: BrowseTarget, url: string) {
  switch (target.kind) {
    case "repo":
      return new URL(url).pathname.slice(1);
    case "issue":
      return `Issue #${target.number}`;
    case "pr":
      return `PR #${target.number}`;
    case "compare":
      return `${target.base}...${target.head}`;
    case "commit":
      return target.sha.slice(0, 12);
    case "directory":
      return (
        target.path ||
        (target.ref.kind === "branch" ? target.ref.name : target.ref.sha.slice(0, 12))
      );
    case "history":
      return `History: ${target.path}`;
    default: {
      const { lines, path } = target;
      const label = target.kind === "blame" ? `Blame: ${path}` : path;
      if (!lines) return label;
      if (lines.start === lines.end) return `${label}:${lines.start}`;
      return `${label}:${lines.start}-${lines.end}`;
    }
  }
}

export function formatBrowseMarkdown(url: string, target: BrowseTarget) {
  const label = markdownLabel(target, url).replace(/[\\[\]*_`~]/gu, "\\$&");
  const destination = url.replaceAll("(", "%28").replaceAll(")", "%29");
  return `[${label}](${destination})`;
}

interface LinkDestination {
  env: NodeJS.ProcessEnv;
  open: (url: string) => Promise<boolean>;
  copy: (url: string) => Promise<void>;
}

export async function deliverBrowseLink(
  plan: { url: string; copy: boolean; clipboardText?: string },
  destination: LinkDestination,
) {
  const { SSH_CONNECTION, SSH_CLIENT, SSH_TTY, MOSH_IP, MOSH_CONNECTION } = destination.env;
  const remote = SSH_CONNECTION || SSH_CLIENT || SSH_TTY || MOSH_IP || MOSH_CONNECTION;
  if (!plan.copy && !remote && (await destination.open(plan.url).catch(() => false))) {
    return { message: `Opened: ${plan.url}`, failed: false };
  }
  const text = plan.clipboardText ?? plan.url;
  try {
    await destination.copy(text);
    return { message: `Copied: ${text}`, failed: false };
  } catch {
    return { message: `Could not copy the link. Copy it manually: ${text}`, failed: true };
  }
}
