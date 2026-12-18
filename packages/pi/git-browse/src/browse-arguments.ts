import { GitBrowseError } from "./browse-repository.ts";

/**
 * One-based, inclusive, and ordered even when entered backwards.
 */
export interface BrowseLineRange {
  start: number;
  end: number;
}

interface BrowseOptions {
  copy: boolean;
  markdown: boolean;
  remote?: string;
  revision?: string;
  permalink: boolean;
}

type BrowseInput =
  | { kind: "current" }
  | { kind: "repo" }
  | { kind: "pick" }
  | { kind: "history"; value: string; lines?: BrowseLineRange }
  | { kind: "blame"; value: string; lines?: BrowseLineRange }
  | { kind: "compare"; base: string; head: string }
  | { kind: "issue"; number: number }
  | { kind: "pr"; number: number }
  | { kind: "path-or-revision"; value: string; lines?: BrowseLineRange };

export type BrowseRequest = BrowseOptions & BrowseInput;

export const browseOptions = ["--copy", "--markdown", "--permalink", "--remote", "--ref"];
export const browseCommands = ["repo", "pick", "history", "blame", "compare", "issue", "pr"];
export const revisionlessCommands = ["repo", "compare", "issue", "pr"];

/**
 * Stop at the first non-option so spaces in file paths survive parsing and completion.
 */
export function splitBrowseOptions(input: string) {
  const options = new Map<string, string>();
  let rest = input.trimStart();
  while (rest.startsWith("--")) {
    const option = /^\S+/u.exec(rest)?.[0];
    if (!option || !browseOptions.includes(option)) break;
    rest = rest.slice(option.length).trimStart();
    let value = "";
    if (option === "--remote" || option === "--ref") {
      const token = /^\S+/u.exec(rest)?.[0] ?? "";
      value = unquoteBrowseValue(token);
      if (!value || value.startsWith("-")) return { options, rest, missing: option };
      rest = rest.slice(token.length).trimStart();
    }
    options.set(option, value);
  }
  return { options, rest };
}

function unquoteBrowseValue(value: string) {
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

function parseBrowsePath(
  input: string,
  kind: "history" | "blame" | "path-or-revision",
): BrowseInput {
  const target = unquoteBrowseValue(input);
  const suffix = /:(\d+)(?:-(\d+))?$/u.exec(target);
  const value = suffix ? unquoteBrowseValue(target.slice(0, suffix.index)) : target;
  if (!value) throw new GitBrowseError("Specify a file path.");
  if (value.startsWith("-")) {
    throw new GitBrowseError("Unknown option. Use ./ before a filename that starts with a dash.");
  }
  if (kind === "history" && suffix)
    throw new GitBrowseError("File history does not accept line numbers.");
  if (kind === "path-or-revision" && browseCommands.includes(value)) {
    throw new GitBrowseError("Use ./ before a filename that matches a Git Browse command.");
  }
  const lines = suffix ? parseLineRange(suffix) : undefined;
  return { kind, value, lines };
}

function parseBrowseTarget(input: string, options: BrowseOptions): BrowseInput {
  if (!input) return { kind: "current" };
  const command = /^\S+/u.exec(input)?.[0] ?? "";
  const argument = input.slice(command.length).trimStart();
  if ((options.permalink || options.revision) && revisionlessCommands.includes(command)) {
    throw new GitBrowseError(`Cannot use --ref or --permalink with this command: ${command}`);
  }
  switch (command) {
    case "repo":
    case "pick":
      if (argument) throw new GitBrowseError(`Unexpected argument after ${command}: ${argument}`);
      return { kind: command };
    case "blame":
    case "history":
      return parseBrowsePath(argument, command);
    case "issue":
    case "pr": {
      const number = Number(argument);
      if (!/^\d+$/u.test(argument) || !Number.isSafeInteger(number) || number < 1) {
        throw new GitBrowseError(`Specify a positive number after ${command}.`);
      }
      return { kind: command, number };
    }
    case "compare": {
      const [base, head, extra] = argument.split("...");
      if (
        !base ||
        !head ||
        extra !== undefined ||
        [base, head].some((ref) => /^[-.]|\s|\.\./u.test(ref))
      ) {
        throw new GitBrowseError(
          "Specify two revisions separated by three dots, for example compare main...HEAD.",
        );
      }
      return { kind: "compare", base, head };
    }
    default:
      return parseBrowsePath(input, "path-or-revision");
  }
}

export function parseBrowseRequest(input: string): BrowseRequest {
  if (/\p{Cc}/u.test(input.replaceAll("\t", ""))) {
    throw new GitBrowseError("Git Browse requires a single line without control characters.");
  }
  const { options, rest, missing } = splitBrowseOptions(input.trim());
  if (missing)
    throw new GitBrowseError(`Specify a value that does not start with a dash after ${missing}.`);
  const markdown = options.has("--markdown");
  const common: BrowseOptions = {
    copy: markdown || options.has("--copy"),
    markdown,
    permalink: options.has("--permalink"),
  };
  const remote = options.get("--remote");
  const revision = options.get("--ref");
  if (remote) common.remote = remote;
  if (revision) common.revision = revision;
  return { ...common, ...parseBrowseTarget(rest, common) };
}
