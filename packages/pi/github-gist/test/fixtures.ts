import type { GhRunner } from "../src/gh.ts";

/** A gist as the GitHub API returns it. */
export function apiGist(
  id: string,
  options: {
    description?: string;
    public?: boolean;
    owner?: string;
    updatedAt?: string;
    files?: Record<string, string>;
  } = {},
): Record<string, unknown> {
  const files = options.files ?? { "notes.md": "# Notes\n" };
  return {
    id,
    description: options.description ?? `Gist ${id}`,
    public: options.public ?? false,
    owner: { login: options.owner ?? "me" },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: options.updatedAt ?? "2026-01-02T00:00:00Z",
    html_url: `https://gist.github.com/me/${id}`,
    history: [{ version: "a" }, { version: "b" }],
    files: Object.fromEntries(
      Object.entries(files).map(([filename, content]) => [
        filename,
        {
          filename,
          language: filename.endsWith(".md") ? "Markdown" : null,
          size: content.length,
          content,
          truncated: false,
        },
      ]),
    ),
  };
}

export interface GhCall {
  args: readonly string[];
  body: unknown;
}

/**
 * A fake `gh` that answers from `respond` and records every call with its parsed JSON body.
 * `respond` returns the value to print as JSON, or throws like a failed command.
 */
export function fakeGh(respond: (call: GhCall) => unknown): { run: GhRunner; calls: GhCall[] } {
  const calls: GhCall[] = [];
  const run: GhRunner = async (args, input) => {
    const call = { args, body: input ? (JSON.parse(input) as unknown) : undefined };
    calls.push(call);
    const result = respond(call);
    return result === undefined ? "" : JSON.stringify(result);
  };
  return { run, calls };
}

/** The API path of a call: the argument that starts with "/". */
export function pathOf(call: GhCall): string | undefined {
  return call.args.find((arg) => arg.startsWith("/"));
}

/** The HTTP method of a call. GET when none is given. */
export function methodOf(call: GhCall): string {
  const index = call.args.indexOf("--method");
  return index >= 0 ? (call.args[index + 1] ?? "GET") : "GET";
}
