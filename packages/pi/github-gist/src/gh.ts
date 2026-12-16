import { spawn } from "node:child_process";

/**
 * Runs `gh` with `args` and returns its standard output. `input` goes to its standard input, for
 * `gh api --input -`. Tests pass a fake runner instead.
 */
export type GhRunner = (args: readonly string[], input?: string) => Promise<string>;

/** A failed `gh` command. `status` is the HTTP status when `gh api` reported one. */
export class GhError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "GhError";
    this.status = status;
  }
}

/** The HTTP status in a `gh api` error, such as 404 in "gh: Not Found (HTTP 404)". */
export function httpStatusOf(stderr: string): number | undefined {
  const match = /\(HTTP (\d{3})\)/.exec(stderr);
  return match ? Number(match[1]) : undefined;
}

/** The first useful line of a `gh` error, without the "gh: " prefix. */
export function ghErrorMessage(stderr: string, exitCode: number | null): string {
  const line = stderr
    .split("\n")
    .map((text) => text.trim())
    .find(Boolean);
  if (!line) return `gh exited with code ${exitCode ?? "unknown"}.`;
  return line.replace(/^gh:\s*/, "");
}

/** Runs the installed GitHub CLI. It uses the account that `gh auth login` signed in. */
export const runGh: GhRunner = (args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn("gh", [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      // No pager and no prompts: the output is read by the extension, not by a person.
      env: { ...process.env, GH_PAGER: "", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new GhError("GitHub CLI not found. Install gh and run `gh auth login`.")
          : error,
      );
    });
    // gh can exit before reading the body. Prefer its diagnostic over a broken pipe.
    let inputError: Error | undefined;
    child.stdin.on("error", (error) => {
      inputError = error;
    });
    child.on("close", (code) => {
      if (code === 0 && inputError) {
        reject(inputError);
        return;
      }
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString("utf8"));
        return;
      }
      const errorText = Buffer.concat(stderr).toString("utf8");
      reject(new GhError(ghErrorMessage(errorText, code), httpStatusOf(errorText)));
    });
    child.stdin.end(input ?? "");
  });
