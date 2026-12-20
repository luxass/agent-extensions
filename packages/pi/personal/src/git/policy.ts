import { shellCommands } from "./shell.ts";
import { disablesSigning, overridesSigning } from "./signing.ts";

const EDITOR_DEFAULTS = "GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true GIT_MERGE_AUTOEDIT=no ";
const EDITOR_COMMANDS = new Set([
  "add",
  "am",
  "cherry-pick",
  "commit",
  "merge",
  "notes",
  "pull",
  "rebase",
  "revert",
  "stash",
  "tag",
]);
const GLOBAL_VALUES = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const WRAPPERS = new Set(["env", "command", "exec", "sudo"]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);

type GitDecision = { block: "hooks" | "signing" } | { command: string };

/** Retain conservative checks for shell constructs we cannot safely rewrite. */
function checkComplexCommand(command: string): GitDecision {
  const text = command.replace(/["'\\]/g, "");
  const args = text.split(/[\s;|&()]+/);
  if (/--no-gpg-sign\b/i.test(text) || disablesSigning(args, args) || overridesSigning(args))
    return { block: "signing" };
  if (/\bgit\b/i.test(text) && /--no-verify\b/.test(text)) return { block: "hooks" };
  return { command };
}

function usesEditor(subcommand: string, args: string[]): boolean {
  if (subcommand === "branch") return args.includes("--edit-description");
  if (subcommand === "config")
    return args.includes("--edit") || args.includes("-e") || args[0] === "edit";
  return EDITOR_COMMANDS.has(subcommand);
}

function checkGitOptions(subcommand: string, args: string[]): GitDecision | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (
      (arg === "-m" || arg === "--message") &&
      (subcommand === "commit" || subcommand === "tag" || subcommand === "merge")
    ) {
      i++;
      continue;
    }
    if (arg === "--no-gpg-sign") return { block: "signing" };
    if (arg === "--no-verify" || (subcommand === "commit" && arg === "-n"))
      return { block: "hooks" };
  }
  return undefined;
}

/** Inspect every invocation before changing any part of the tool input. */
export function gitPolicy(command: string): GitDecision {
  if (!/git|gpgsign|gpg-sign/i.test(command)) return { command };
  const commands = shellCommands(command);
  if (!commands) return checkComplexCommand(command);

  const insertions: number[] = [];
  const assignments: string[] = [];
  for (const words of commands) {
    const args = words.map((word) => word.value);
    let index = 0;
    while (SHELL_KEYWORDS.has(args[index] ?? "")) index++;
    while (ASSIGNMENT.test(args[index] ?? "")) index++;
    const start = words[index]?.start;
    while (WRAPPERS.has(args[index] ?? "")) {
      index++;
      while (args[index]?.startsWith("-") || ASSIGNMENT.test(args[index] ?? "")) index++;
    }
    const executable = args[index]?.split("/").at(-1);
    assignments.push(...args.slice(0, executable === "export" ? args.length : index));
    if (executable !== "git" || start === undefined) {
      // An unknown wrapper or shell can itself run Git. Check only this segment.
      if (
        args.some((arg) => /(?:^|\s|\/)git(?:\s|$)/.test(arg)) &&
        !["echo", "printf", "rg", "grep"].includes(executable ?? "")
      ) {
        const decision = checkComplexCommand(args.join(" "));
        if ("block" in decision) return decision;
      }
      continue;
    }
    const firstOption = ++index;
    while (args[index]?.startsWith("-")) {
      index += GLOBAL_VALUES.has(args[index]!) ? 2 : 1;
    }
    const subcommand = args[index] ?? "";
    const options = args.slice(index + 1);
    if (disablesSigning(args.slice(firstOption, index), subcommand === "config" ? options : []))
      return { block: "signing" };
    const block = checkGitOptions(subcommand, options);
    if (block) return block;
    if (usesEditor(subcommand, options)) insertions.push(start);
  }
  if (overridesSigning(assignments)) return { block: "signing" };
  for (const offset of insertions.toReversed()) {
    command = command.slice(0, offset) + EDITOR_DEFAULTS + command.slice(offset);
  }
  return { command };
}
