import type { Theme } from "@earendil-works/pi-coding-agent";

import type { GhRunner } from "../src/gh.ts";

export const gistTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as Theme;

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
  const owner = options.owner ?? "me";
  const files = options.files ?? { "notes.md": "# Notes\n" };
  return {
    id,
    description: options.description ?? `Gist ${id}`,
    public: options.public ?? false,
    owner: { login: owner },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: options.updatedAt ?? "2026-01-02T00:00:00Z",
    html_url: `https://gist.github.com/${owner}/${id}`,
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
  method: string;
  path: string | undefined;
  body: unknown;
}

export function fakeGh(respond: (call: GhCall) => unknown) {
  const calls: GhCall[] = [];
  const run: GhRunner = async (args, input) => {
    const methodIndex = args.indexOf("--method");
    const call: GhCall = {
      args,
      method: methodIndex < 0 ? "GET" : (args[methodIndex + 1] ?? "GET"),
      path: args.find((arg) => arg.startsWith("/")),
      body: input ? JSON.parse(input) : undefined,
    };
    calls.push(call);
    const result = respond(call);
    return result === undefined ? "" : JSON.stringify(result);
  };
  return { run, calls };
}
