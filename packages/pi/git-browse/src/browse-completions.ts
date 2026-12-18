import { browseOptions, splitBrowseOptions } from "./browse-arguments.ts";
import type { BrowseCommandRunner } from "./browse-repository.ts";

/**
 * Complete one path segment at a time, retaining options in the replacement text.
 */
export function browseCompletions(input: string, files: string[]) {
  const { flags, rest } = splitBrowseOptions(input);
  const prefix = rest.replace(/^["']/u, "");
  const base = [...flags].map((flag) => `${flag} `).join("");
  const options = new Set(
    [...browseOptions, "repo"].filter((item) => !flags.has(item) && item.startsWith(prefix)),
  );
  for (const file of files) {
    if (!file || /\p{Cc}/u.test(file)) continue;
    const needsPrefix = file === "repo" || file.startsWith("-") || prefix.startsWith("./");
    const path = needsPrefix ? `./${file}` : file;
    if (!path.startsWith(prefix)) continue;
    const slash = path.indexOf("/", prefix.length);
    options.add(slash < 0 ? path : path.slice(0, slash + 1));
    if (options.size >= 100) break;
  }
  return [...options].map((label) => ({ label, value: base + label }));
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
