import type { GhRunner } from "./gh.ts";

/** One file in the gist list. The list has no file content. */
export interface GistFileSummary {
  filename: string;
  /** The language GitHub detected, such as "Markdown". */
  language: string | undefined;
  /** Size in bytes. */
  size: number;
}

/** A gist as the list returns it. */
export interface GistSummary {
  id: string;
  description: string;
  public: boolean;
  /** Login of the owner. Starred gists can belong to other people. */
  owner: string | undefined;
  createdAt: string;
  updatedAt: string;
  url: string;
  files: GistFileSummary[];
}

/** One file of a gist with its content. */
export interface GistFile extends GistFileSummary {
  content: string;
  /** True when GitHub cut the content because the file is too large. */
  truncated: boolean;
}

/** A gist with the content of its files. */
export interface GistDetail extends Omit<GistSummary, "files"> {
  files: GistFile[];
  /** Number of saved revisions. */
  revisions: number;
  /** GitHub omitted some file names, not just part of a file's content. */
  filesTruncated: boolean;
}

/** File changes for `PATCH /gists/{id}`. `null` removes the file. */
export type GistFileChanges = Record<string, { content?: string; filename?: string } | null>;

export interface NewGist {
  description: string;
  public: boolean;
  files: Record<string, string>;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(object: JsonObject, key: string): string {
  const value = object[key];
  return typeof value === "string" ? value : "";
}

function filesObject(object: JsonObject): JsonObject {
  return isObject(object.files) ? object.files : {};
}

function parseFileSummary(key: string, value: unknown): GistFileSummary {
  const file = isObject(value) ? value : {};
  const language = file.language;
  return {
    filename: stringField(file, "filename") || key,
    language: typeof language === "string" && language ? language : undefined,
    size: typeof file.size === "number" ? file.size : 0,
  };
}

function parseSummaryFields(value: unknown): Omit<GistSummary, "files"> & { raw: JsonObject } {
  if (!isObject(value) || typeof value.id !== "string" || !value.id) {
    throw new Error("GitHub returned a gist without an id.");
  }
  const owner = isObject(value.owner) ? value.owner.login : undefined;
  return {
    raw: value,
    id: value.id,
    description: stringField(value, "description"),
    public: value.public === true,
    owner: typeof owner === "string" ? owner : undefined,
    createdAt: stringField(value, "created_at"),
    updatedAt: stringField(value, "updated_at"),
    url: stringField(value, "html_url") || `https://gist.github.com/${value.id}`,
  };
}

/** Reads one gist from the list endpoints. */
export function parseGistSummary(value: unknown): GistSummary {
  const { raw, ...fields } = parseSummaryFields(value);
  const files = Object.entries(filesObject(raw)).map(([key, file]) => parseFileSummary(key, file));
  return { ...fields, files };
}

/** Reads one gist from `GET /gists/{id}`, with the content of its files. */
export function parseGistDetail(value: unknown): GistDetail {
  const { raw, ...fields } = parseSummaryFields(value);
  const files = Object.entries(filesObject(raw)).map(([key, value]): GistFile => {
    const file = isObject(value) ? value : {};
    const summary = parseFileSummary(key, file);
    return {
      filename: summary.filename,
      language: summary.language,
      size: summary.size,
      content: stringField(file, "content"),
      truncated: file.truncated === true,
    };
  });
  const revisions = Array.isArray(raw.history) ? raw.history.length : 0;
  return { ...fields, files, revisions, filesTruncated: raw.truncated === true };
}

/** The list part of a gist detail, so the list can show a gist that was just loaded or changed. */
export function summaryOf(detail: GistDetail): GistSummary {
  return {
    id: detail.id,
    description: detail.description,
    public: detail.public,
    owner: detail.owner,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    url: detail.url,
    files: detail.files.map(({ filename, language, size }) => ({ filename, language, size })),
  };
}

/**
 * Pages from `gh api --paginate --slurp`: one array per page. Flattens them into one list.
 */
export function parseGistPages(output: string): GistSummary[] {
  const pages: unknown = JSON.parse(output);
  if (!Array.isArray(pages)) throw new Error("GitHub returned an unexpected gist list.");
  const items: unknown[] = [];
  for (const page of pages as unknown[]) {
    if (Array.isArray(page)) items.push(...(page as unknown[]));
    else items.push(page);
  }
  return items.map(parseGistSummary);
}

function gistPath(id: string): string {
  return `/gists/${encodeURIComponent(id)}`;
}

/** Gist requests through `gh api`, signed in as the user of the GitHub CLI. */
export class GistClient {
  private readonly run: GhRunner;

  constructor(run: GhRunner) {
    this.run = run;
  }

  private async json(args: readonly string[], body?: unknown): Promise<unknown> {
    const input = body === undefined ? undefined : JSON.stringify(body);
    const output = await this.run(
      ["api", ...args, ...(input === undefined ? [] : ["--input", "-"])],
      input,
    );
    return output.trim() ? JSON.parse(output) : undefined;
  }

  /** The login of the signed-in user. */
  async currentUser(): Promise<string> {
    const user = await this.json(["/user"]);
    const login = isObject(user) ? user.login : undefined;
    if (typeof login !== "string") throw new Error("GitHub did not return the signed-in user.");
    return login;
  }

  /** Every gist of the signed-in user, public and secret. */
  async listOwned(): Promise<GistSummary[]> {
    return parseGistPages(await this.run(["api", "--paginate", "--slurp", "/gists?per_page=100"]));
  }

  /** Every gist the signed-in user starred. */
  async listStarred(): Promise<GistSummary[]> {
    return parseGistPages(
      await this.run(["api", "--paginate", "--slurp", "/gists/starred?per_page=100"]),
    );
  }

  async get(id: string): Promise<GistDetail> {
    return parseGistDetail(await this.json([gistPath(id)]));
  }

  async create(gist: NewGist): Promise<GistDetail> {
    const files = Object.fromEntries(
      Object.entries(gist.files).map(([filename, content]) => [filename, { content }]),
    );
    return parseGistDetail(
      await this.json(["--method", "POST", "/gists"], {
        description: gist.description,
        public: gist.public,
        files,
      }),
    );
  }

  /** Changes the description, or adds, edits, renames, or removes files. */
  async update(
    id: string,
    changes: { description?: string; files?: GistFileChanges },
  ): Promise<GistDetail> {
    return parseGistDetail(await this.json(["--method", "PATCH", gistPath(id)], changes));
  }

  async delete(id: string): Promise<void> {
    await this.run(["api", "--method", "DELETE", gistPath(id)]);
  }

  async star(id: string): Promise<void> {
    await this.run(["api", "--method", "PUT", `${gistPath(id)}/star`]);
  }

  async unstar(id: string): Promise<void> {
    await this.run(["api", "--method", "DELETE", `${gistPath(id)}/star`]);
  }

  /** Opens the gist on github.com in the default browser. */
  async openInBrowser(id: string): Promise<void> {
    await this.run(["gist", "view", id, "--web"]);
  }
}
