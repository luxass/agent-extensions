import { GitBrowseError } from "./browse-repository.ts";

/**
 * One-based, inclusive, and ordered even when entered backwards.
 */
export interface BrowseLineRange {
  start: number;
  end: number;
}

export type BrowseRequest = { copy: boolean } & (
  | { kind: "repo" }
  | { kind: "current"; permalink: boolean }
  | { kind: "path-or-revision"; value: string; lines?: BrowseLineRange; permalink: boolean }
);

export const browseOptions = ["--copy", "--permalink"];

/**
 * Keep the remaining text intact: a single path can contain spaces.
 */
export function splitBrowseOptions(input: string) {
  const flags = new Set<string>();
  let rest = input.trimStart();
  while (rest.startsWith("--")) {
    const option = /^\S+/u.exec(rest)?.[0];
    if (!option || !browseOptions.includes(option)) break;
    flags.add(option);
    rest = rest.slice(option.length).trimStart();
  }
  return { flags, rest };
}

function unquotePath(value: string) {
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.endsWith(quote)) return value.slice(1, -1);
  return value;
}

function parseLineRange(match: RegExpExecArray): BrowseLineRange {
  const start = Number(match[1]);
  const end = Number(match[2] ?? start);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
    throw new GitBrowseError("Use positive line numbers, for example src/index.ts:10-20.");
  }
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export function parseBrowseRequest(input: string): BrowseRequest {
  const { flags, rest } = splitBrowseOptions(input.trim());
  const copy = flags.has("--copy");
  const permalink = flags.has("--permalink");
  if (!rest) return { kind: "current", copy, permalink };

  const target = unquotePath(rest);
  const suffix = /:(\d+)(?:-(\d+))?$/u.exec(target);
  const value = suffix ? unquotePath(target.slice(0, suffix.index)) : target;
  if (!value) throw new GitBrowseError("Specify a path before the line number.");
  if (value.startsWith("-")) {
    throw new GitBrowseError("Unknown option. Use ./ before a filename that starts with a dash.");
  }
  if (value === "repo") {
    if (suffix || permalink) {
      throw new GitBrowseError("The repository home page has no lines or permanent revision.");
    }
    return { kind: "repo", copy };
  }
  const lines = suffix ? parseLineRange(suffix) : undefined;
  return { kind: "path-or-revision", copy, permalink, value, lines };
}
