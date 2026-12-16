import { gistLabel } from "./format.ts";
import {
  summaryOf,
  type GistClient,
  type GistDetail,
  type GistFile,
  type GistSummary,
  type NewGist,
} from "./gists.ts";

/** Which gists the list shows. "all", "public", and "secret" are the user's own gists. */
export type GistFilter = "all" | "public" | "secret" | "starred";

export const GIST_FILTERS: readonly GistFilter[] = ["all", "public", "secret", "starred"];

/** A cached gist detail, or the state of its request. */
type DetailEntry =
  | { state: "loading" }
  | { state: "loaded"; detail: GistDetail }
  | { state: "error"; message: string };

/**
 * A save found that the gist changed on GitHub after the edit started. `latest` is the gist as it
 * is now, so the edit can be compared with it again.
 */
export class GistConflictError extends Error {
  readonly latest: GistDetail;

  constructor(latest: GistDetail) {
    super("This gist changed on GitHub after you opened it.");
    this.name = "GistConflictError";
    this.latest = latest;
  }
}

/** The text of an unknown error, for a notice. */
export function errorText(error: unknown): string {
  return gistLabel(error instanceof Error ? error.message : String(error));
}

/** The description of a gist, or its first file name when it has none. */
export function gistTitle(gist: Pick<GistSummary, "description" | "files">): string {
  return gistLabel(gist.description.trim() || gist.files[0]?.filename || "Untitled gist");
}

/** Whether a gist matches a search: every word is in the description or a file name. */
export function gistMatches(gist: GistSummary, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = [gist.description, ...gist.files.map((file) => file.filename)]
    .join("\n")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The gist explorer without its terminal UI: the loaded lists, the filter, the search, the
 * selection, the loaded gists, and the changes. Every change updates the lists and the cache.
 */
export class GistExplorer {
  filter: GistFilter = "all";
  query = "";
  login: string | undefined;
  owned: GistSummary[] | undefined;
  starred: GistSummary[] | undefined;
  /** Why the lists could not be loaded. */
  loadError: string | undefined;
  private pendingLoad: Promise<void> | undefined;
  private readonly writesDuringLoad = new Map<string, GistDetail | null>();
  private readonly starsDuringLoad = new Map<string, GistSummary | null>();

  private selectedId: string | undefined;
  private readonly details = new Map<string, DetailEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly client: GistClient;

  constructor(client: GistClient) {
    this.client = client;
  }

  /** Calls `listener` after every change. Returns a function that removes it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  get loading(): boolean {
    return this.pendingLoad !== undefined;
  }

  /** Loads the lists once, sharing the request with callers while it is in flight. */
  load(): Promise<void> {
    if (this.pendingLoad) return this.pendingLoad;
    this.loadError = undefined;
    this.pendingLoad = this.loadLists();
    this.changed();
    return this.pendingLoad;
  }

  private async loadLists(): Promise<void> {
    try {
      const [login, owned, starred] = await Promise.all([
        this.client.currentUser(),
        this.client.listOwned(),
        this.client.listStarred(),
      ]);
      this.login = login;
      // The lists can predate writes that finished while loading. Keep those writes
      // without dropping unrelated results, especially on the first load.
      this.details.clear();
      const ownedById = new Map(owned.map((gist) => [gist.id, gist]));
      const starredById = new Map(starred.map((gist) => [gist.id, gist]));
      for (const [id, gist] of this.starsDuringLoad) {
        if (gist) starredById.set(id, ownedById.get(id) ?? gist);
        else starredById.delete(id);
      }
      for (const [id, detail] of this.writesDuringLoad) {
        if (!detail) {
          ownedById.delete(id);
          starredById.delete(id);
          continue;
        }
        this.details.set(id, { state: "loaded", detail });
        const summary = summaryOf(detail);
        ownedById.set(id, summary);
        if (starredById.has(id)) starredById.set(id, summary);
      }
      this.owned = [...ownedById.values()];
      this.starred = [...starredById.values()];
    } catch (error) {
      this.loadError = errorText(error);
    } finally {
      this.writesDuringLoad.clear();
      this.starsDuringLoad.clear();
      this.pendingLoad = undefined;
      this.changed();
    }
  }

  /** The gists the filter and the search show, the most recently updated first. */
  rows(): GistSummary[] {
    const source = this.filter === "starred" ? this.starred : this.owned;
    const shown = (source ?? []).filter(
      (gist) =>
        (this.filter === "public" ? gist.public : this.filter === "secret" ? !gist.public : true) &&
        gistMatches(gist, this.query),
    );
    return shown.toSorted((first, second) => second.updatedAt.localeCompare(first.updatedAt));
  }

  /** How many gists each filter tab holds, before the search. */
  counts(): Record<GistFilter, number> {
    const owned = this.owned ?? [];
    const publicCount = owned.filter((gist) => gist.public).length;
    return {
      all: owned.length,
      public: publicCount,
      secret: owned.length - publicCount,
      starred: this.starred?.length ?? 0,
    };
  }

  setFilter(filter: GistFilter): void {
    this.filter = filter;
    this.changed();
  }

  setQuery(query: string): void {
    this.query = query;
    this.changed();
  }

  /** The selected gist. Falls back to the first shown gist when the selection is not shown. */
  selected(): GistSummary | undefined {
    const rows = this.rows();
    const selected = rows.find((gist) => gist.id === this.selectedId) ?? rows[0];
    this.selectedId = selected?.id;
    return selected;
  }

  select(id: string | undefined): void {
    this.selectedId = id;
  }

  move(delta: number): void {
    const rows = this.rows();
    if (!rows.length) return;
    const index = rows.findIndex((gist) => gist.id === this.selected()?.id);
    this.selectedId = rows[Math.max(0, Math.min(rows.length - 1, index + delta))]?.id;
  }

  isStarred(id: string): boolean {
    return this.starred?.some((gist) => gist.id === id) ?? false;
  }

  /** Whether the signed-in user owns the gist and can change it. */
  canEdit(gist: Pick<GistSummary, "owner">): boolean {
    return gist.owner !== undefined && gist.owner === this.login;
  }

  /**
   * The gist with its file content. Starts loading it when it is not loaded, and returns the
   * state of the request until it is.
   */
  detail(id: string): DetailEntry {
    const entry = this.details.get(id);
    if (entry) return entry;
    const loading: DetailEntry = { state: "loading" };
    this.details.set(id, loading);
    void this.client.get(id).then(
      (detail) => {
        // A reload while the request ran starts over, so this answer is dropped.
        if (this.details.get(id) !== loading) return;
        this.remember(detail);
      },
      (error: unknown) => {
        if (this.details.get(id) !== loading) return;
        this.details.set(id, { state: "error", message: errorText(error) });
        this.changed();
      },
    );
    return loading;
  }

  /** The loaded gist, without starting a request. */
  loadedDetail(id: string): GistDetail | undefined {
    const entry = this.details.get(id);
    return entry?.state === "loaded" ? entry.detail : undefined;
  }

  /** Stores a gist from GitHub and puts its new list entry in the lists that hold it. */
  private remember(detail: GistDetail): void {
    this.details.set(detail.id, { state: "loaded", detail });
    const summary = summaryOf(detail);
    const replace = (list: GistSummary[] | undefined) =>
      list?.map((gist) => (gist.id === detail.id ? summary : gist));
    this.owned = replace(this.owned);
    this.starred = replace(this.starred);
    this.changed();
  }

  private rememberWrite(detail: GistDetail): void {
    if (this.loading) this.writesDuringLoad.set(detail.id, detail);
    this.remember(detail);
  }

  private forget(id: string): void {
    if (this.loading) this.writesDuringLoad.set(id, null);
    this.details.delete(id);
    this.owned = this.owned?.filter((gist) => gist.id !== id);
    this.starred = this.starred?.filter((gist) => gist.id !== id);
    this.changed();
  }

  async create(gist: NewGist): Promise<GistDetail> {
    const detail = await this.client.create(gist);
    if (!this.owned?.some((item) => item.id === detail.id)) {
      this.owned = [summaryOf(detail), ...(this.owned ?? [])];
    }
    // The new gist is shown even when the current tab or search would hide it.
    this.query = "";
    this.filter = "all";
    this.selectedId = detail.id;
    this.rememberWrite(detail);
    return detail;
  }

  async deleteGist(id: string): Promise<void> {
    await this.client.delete(id);
    this.forget(id);
  }

  async setDescription(id: string, description: string): Promise<void> {
    this.rememberWrite(await this.client.update(id, { description }));
  }

  async addFile(id: string, filename: string, content: string): Promise<void> {
    // PATCH replaces a file with the same name. The cached list can be stale
    // by the time the editor closes, so check again just before writing.
    const latest = await this.client.get(id);
    const problem = latest.filesTruncated
      ? "GitHub returned an incomplete file list. Add the file on GitHub."
      : fileNameProblem(filename, latest.files);
    if (problem) {
      this.remember(latest);
      throw new Error(problem);
    }
    this.rememberWrite(await this.client.update(id, { files: { [filename]: { content } } }));
  }

  async renameFile(id: string, filename: string, newName: string): Promise<void> {
    this.rememberWrite(
      await this.client.update(id, { files: { [filename]: { filename: newName } } }),
    );
  }

  async removeFile(id: string, filename: string): Promise<void> {
    this.rememberWrite(await this.client.update(id, { files: { [filename]: null } }));
  }

  /**
   * Saves new content for one file. When `baseUpdatedAt` is set and GitHub has a newer version, nothing is saved and a `GistConflictError` holds the gist as it is now.
   */
  async saveFile(
    id: string,
    filename: string,
    content: string,
    baseUpdatedAt: string | undefined,
  ): Promise<void> {
    if (baseUpdatedAt !== undefined) {
      const latest = await this.client.get(id);
      // GitHub can answer a read right after a write with the version before it. Only a newer
      // version is a conflict. The timestamps are ISO 8601 in UTC, so they sort as text.
      if (latest.updatedAt > baseUpdatedAt) {
        this.remember(latest);
        throw new GistConflictError(latest);
      }
    }
    this.rememberWrite(await this.client.update(id, { files: { [filename]: { content } } }));
  }

  async toggleStar(gist: GistSummary): Promise<boolean> {
    if (this.isStarred(gist.id)) {
      await this.client.unstar(gist.id);
      if (this.loading) this.starsDuringLoad.set(gist.id, null);
      this.starred = this.starred?.filter((item) => item.id !== gist.id);
      this.changed();
      return false;
    }
    await this.client.star(gist.id);
    if (this.loading) this.starsDuringLoad.set(gist.id, gist);
    if (!this.isStarred(gist.id)) this.starred = [gist, ...(this.starred ?? [])];
    this.changed();
    return true;
  }
}

/** Checks a new file name against the gist's other files. Returns the problem, if any. */
export function fileNameProblem(
  name: string,
  files: readonly GistFile[] | undefined,
): string | undefined {
  if (!name.trim()) return "A file name is required.";
  if (name.includes("/")) return "Gist file names cannot contain “/”.";
  if (files?.some((file) => file.filename === name)) return `This gist already has ${name}.`;
  return undefined;
}
