import {
  browseCommands,
  browseOptions,
  revisionlessCommands,
  splitBrowseOptions,
} from "./browse-arguments.ts";
import type { BrowseCommandRunner } from "./browse-repository.ts";

/**
 * Complete one path segment at a time, retaining options in the replacement text.
 */
export function browseCompletions(input: string, files: string[]) {
  const { options, rest, missing } = splitBrowseOptions(input);
  if (missing || (!rest && /\S$/u.test(input))) return [];
  const command = /^(\S+)\s+/u.exec(rest)?.[1];
  const fileCommand = command === "history" || command === "blame";
  if (command && browseCommands.includes(command) && !fileCommand) return [];

  const target = fileCommand ? rest.slice(command.length).trimStart() : rest;
  const prefix = target.replace(/^["']/u, "");
  const base = input.slice(0, input.length - target.length);
  const suggestions = new Set<string>();
  if (!fileCommand) {
    const hasRevision = options.has("--ref") || options.has("--permalink");
    for (const item of [...browseOptions, ...browseCommands]) {
      if (hasRevision && revisionlessCommands.includes(item)) continue;
      if (!options.has(item) && item.startsWith(prefix)) suggestions.add(item);
    }
  }
  for (const file of files) {
    if (!file || /\p{Cc}/u.test(file)) continue;
    const reserved = !fileCommand && browseCommands.includes(file.split(/\s/u)[0] ?? "");
    const path = reserved || file.startsWith("-") || prefix.startsWith("./") ? `./${file}` : file;
    if (!path.startsWith(prefix)) continue;
    const slash = path.indexOf("/", prefix.length);
    suggestions.add(slash < 0 ? path : path.slice(0, slash + 1));
    if (suggestions.size >= 100) break;
  }
  return [...suggestions].map((label) => ({ label, value: base + label }));
}

/**
 * Create a fresh cache for each session so suggestions stay relative to its working directory.
 */
export function createBrowseCompletions(run: BrowseCommandRunner) {
  let files: string[] = [];
  let expires = 0;
  return async (prefix: string) => {
    if (expires <= Date.now()) {
      const result = await run("git", ["ls-files", "-z"]).catch(() => undefined);
      files = result?.code === 0 ? result.stdout.split("\0") : [];
      expires = Date.now() + 2000;
    }
    const items = browseCompletions(prefix, files);
    return items.length ? items : null;
  };
}
