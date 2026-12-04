/**
 * The /find-all index: a SQLite database with a contentless FTS5 table.
 *
 * The index never stores message text. Each searchable item keeps the byte
 * range of its session-file line, and search reads that line back to verify
 * the hit and build the preview. Several pi processes can share the database:
 * every write runs in a BEGIN IMMEDIATE transaction that rereads the file's
 * indexed offset first, and a short claim keeps two processes off one file.
 *
 * Runs only in the index worker: erasable TypeScript only, no pi imports.
 */

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, statSync, type BigIntStats } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import { type SearchHit, windowAroundMatch } from "./hits.ts";
import { checkpointDigest, readCompleteLines, readLineAt } from "./jsonl-reader.ts";
import { cwdMatches, kindAllowed, matchesItem, parseQuery, type RoleFilter, termPatterns } from "./query.ts";
import { extractSearchableItems, type ItemKind, type SearchableItem } from "./searchable-text.ts";

/** Bump when the tables change. An index with another version is dropped and rebuilt. */
const SCHEMA_VERSION = "2";

/** Bytes of session file read per write transaction, to keep lock times short. */
const BYTES_PER_TRANSACTION = 4 * 1024 * 1024;

/** How long a claim on a file lasts unless renewed. Covers crashed processes. */
const CLAIM_MILLISECONDS = 60_000;

/** Upper bound of candidates read from FTS for one search. */
const MAX_CANDIDATES = 20_000;

/** Upper bound of candidate lines read back from disk for one search. */
const MAX_VERIFIED_LINES = 4_000;

/** Parsed lines kept between searches, so typing more letters stays fast. */
const LINE_CACHE_ENTRIES = 3_000;

const ALL_KINDS: readonly ItemKind[] = ["user", "assistant", "toolCall", "toolResult", "shell"];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS index_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_files (
  file_id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  identity TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  modified_ns TEXT NOT NULL DEFAULT '',
  generation INTEGER NOT NULL DEFAULT 0,
  indexed_bytes INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  session_name TEXT,
  last_entry_id TEXT,
  last_activity INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS entry_parents (
  file_id INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  parent_id TEXT,
  PRIMARY KEY (file_id, entry_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS items (
  item_id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  kind TEXT NOT NULL,
  tool_name TEXT,
  line_offset INTEGER NOT NULL,
  line_length INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_by_file ON items (file_id);
CREATE INDEX IF NOT EXISTS items_by_time ON items (created_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS items_text USING fts5 (
  body,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;

const DROP_SQL = `
DROP TABLE IF EXISTS items_text;
DROP TABLE IF EXISTS items;
DROP TABLE IF EXISTS entry_parents;
DROP TABLE IF EXISTS session_files;
DROP TABLE IF EXISTS index_meta;
`;

type Row = Record<string, SQLOutputValue>;

function text(value: SQLOutputValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function optionalText(value: SQLOutputValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function integer(value: SQLOutputValue | undefined): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  return 0;
}

function fileIdentity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`;
}

/**
 * The modification time as `session_files.modified_ns` keeps it: whole
 * nanoseconds, as text because they do not fit a JavaScript number. It is only
 * compared for equality, to tell whether the file was written to since.
 */
function modificationTime(stats: BigIntStats): string {
  return stats.mtimeNs.toString();
}

/**
 * Lists session files below each root: `root/*.jsonl` and `root/<dir>/*.jsonl`,
 * which is how pi lays out its session directory. Newest files come first so
 * recent sessions become searchable early in a first build.
 */
export function listSessionFiles(roots: readonly string[]): string[] {
  const found = new Map<string, number>();
  const visit = (directory: string, depth: number): void => {
    let names;
    try {
      names = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of names) {
      const path = join(directory, dirent.name);
      if (dirent.isDirectory() && depth > 0) {
        visit(path, depth - 1);
      } else if (dirent.isFile() && dirent.name.endsWith(".jsonl") && !found.has(path)) {
        try {
          found.set(path, statSync(path).mtimeMs);
        } catch {
          // Deleted while listing.
        }
      }
    }
  };
  for (const root of roots) {
    visit(root, 1);
  }
  return [...found.entries()].sort((left, right) => right[1] - left[1]).map(([path]) => path);
}

/**
 * Turns query terms into an FTS5 expression that finds candidates. Each term
 * becomes a phrase of its word tokens with a prefix match on the last token,
 * so `sess` finds `session`. Terms without letters or digits are left to the
 * exact check. Returns undefined when no term has a token.
 */
export function buildMatchExpression(terms: readonly string[]): string | undefined {
  const phrases: string[] = [];
  for (const term of terms) {
    const tokens = term.match(/[\p{L}\p{N}\p{Co}]+/gu);
    if (tokens !== null) {
      phrases.push(`"${tokens.join(" ")}"*`);
    }
  }
  return phrases.length > 0 ? phrases.join(" AND ") : undefined;
}

export type FileSyncResult = "unchanged" | "updated" | "busy" | "stopped" | "missing";

export interface SyncProgress {
  done: number;
  total: number;
  /** True when this step committed new data, so a running search may want to refresh. */
  changed: boolean;
}

export interface SyncOptions {
  onProgress?: (progress: SyncProgress) => void;
  /** Checked between transactions. Return true to stop early and cleanly. */
  shouldStop?: () => boolean;
}

export interface SyncSummary {
  files: number;
  updated: number;
  removed: number;
  busy: number;
  failed: number;
  stopped: boolean;
}

export interface IndexSearchRequest {
  queryText: string;
  roleFilter: RoleFilter;
  limit: number;
  /** Checked between candidate lines. Return true to abandon the search. */
  shouldStop?: () => boolean;
}

export interface IndexSearchResult {
  hits: SearchHit[];
  /** True when more matches may exist than were returned or verified. */
  truncated: boolean;
  /** True when shouldStop ended the search early. */
  stopped: boolean;
}

interface FileInfo {
  path: string;
  identity: string;
  /** Goes up each time the file is indexed again from the start. Part of every cache key. */
  generation: number;
  sessionId: string;
  cwd: string;
  sessionName: string | undefined;
  lastEntryId: string | undefined;
  indexedBytes: number;
}

interface Candidate {
  fileId: number;
  entryId: string;
  part: number;
  lineOffset: number;
  lineLength: number;
}

interface IndexedEntryState {
  sessionId: string;
  cwd: string;
  sessionName: string | undefined;
  lastEntryId: string | undefined;
  lastActivity: number;
}

export interface SessionIndexOptions {
  /** Identifies this process in file claims. */
  ownerId: string;
  /** Clock, replaceable in tests. */
  now?: () => number;
}

export class SessionIndex {
  private readonly db: DatabaseSync;
  private readonly ownerId: string;
  private readonly now: () => number;
  private readonly lineCache = new Map<string, SearchableItem[]>();
  private readonly activeBranchCache = new Map<string, Set<string>>();
  private readonly statements = new Map<string, StatementSync>();

  constructor(databasePath: string, options: SessionIndexOptions) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.ownerId = options.ownerId;
    this.now = options.now ?? Date.now;
    this.db.exec("PRAGMA busy_timeout = 15000");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.ensureSchema();
  }

  close(): void {
    this.statements.clear();
    this.db.close();
  }

  private ensureSchema(): void {
    this.inWriteTransaction(() => {
      const hasMeta = this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'index_meta'")
        .get();
      if (hasMeta !== undefined) {
        const row = this.db.prepare("SELECT value FROM index_meta WHERE key = 'schema_version'").get();
        if (row !== undefined && text(row.value) === SCHEMA_VERSION) {
          return;
        }
        this.db.exec(DROP_SQL);
      }
      this.db.exec(SCHEMA_SQL);
      this.db
        .prepare("INSERT OR REPLACE INTO index_meta (key, value) VALUES ('schema_version', ?)")
        .run(SCHEMA_VERSION);
    });
  }

  private statement(sql: string): StatementSync {
    let prepared = this.statements.get(sql);
    if (prepared === undefined) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }

  /** Runs `work` holding SQLite's write lock, so no other process writes meanwhile. */
  private inWriteTransaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Indexing

  /** Brings the index up to date with the session files below `roots`. */
  sync(roots: readonly string[], options: SyncOptions = {}): SyncSummary {
    const summary: SyncSummary = { files: 0, updated: 0, removed: 0, busy: 0, failed: 0, stopped: false };
    summary.removed = this.removeDeletedFiles();

    const files = listSessionFiles(roots);
    summary.files = files.length;
    let done = 0;
    for (const path of files) {
      if (options.shouldStop?.() === true) {
        summary.stopped = true;
        break;
      }
      let result: FileSyncResult;
      try {
        result = this.syncFile(path, options.shouldStop);
      } catch {
        summary.failed += 1;
        result = "unchanged";
      }
      if (result === "updated") {
        summary.updated += 1;
      } else if (result === "busy") {
        summary.busy += 1;
      } else if (result === "stopped") {
        summary.stopped = true;
      }
      done += 1;
      options.onProgress?.({ done, total: files.length, changed: result === "updated" });
      if (summary.stopped) {
        break;
      }
    }
    return summary;
  }

  /** Drops index data for files that no longer exist. Returns how many were dropped. */
  removeDeletedFiles(): number {
    const rows = this.statement("SELECT file_id, path FROM session_files").all();
    let removed = 0;
    for (const row of rows) {
      if (!existsSync(text(row.path))) {
        this.inWriteTransaction(() => this.deleteFile(integer(row.file_id)));
        removed += 1;
      }
    }
    return removed;
  }

  private deleteFile(fileId: number): void {
    this.clearFileContent(fileId);
    this.statement("DELETE FROM session_files WHERE file_id = ?").run(fileId);
  }

  private clearFileContent(fileId: number): void {
    this.statement("DELETE FROM items_text WHERE rowid IN (SELECT item_id FROM items WHERE file_id = ?)").run(fileId);
    this.statement("DELETE FROM items WHERE file_id = ?").run(fileId);
    this.statement("DELETE FROM entry_parents WHERE file_id = ?").run(fileId);
  }

  /**
   * Indexes whatever was appended to one file since the last run, or the whole
   * file again when it was replaced or rewritten.
   *
   * Every sync calls this for every session file, so an unchanged file must
   * cost one stat and one row lookup, never a read. Unchanged means the same
   * file, fully indexed, with the modification time the index last saw. A
   * rewrite that keeps both the size and the modification time is not noticed.
   */
  syncFile(path: string, shouldStop?: () => boolean): FileSyncResult {
    let stats: BigIntStats;
    try {
      stats = statSync(path, { bigint: true });
    } catch {
      return "missing";
    }
    const row = this.statement("SELECT identity, modified_ns, indexed_bytes FROM session_files WHERE path = ?").get(path);
    if (
      row !== undefined &&
      text(row.identity) === fileIdentity(stats) &&
      text(row.modified_ns) === modificationTime(stats) &&
      integer(row.indexed_bytes) === Number(stats.size)
    ) {
      return "unchanged";
    }
    if (!this.claim(path)) {
      return "busy";
    }
    let changed = false;
    try {
      for (;;) {
        const step = this.indexNextChunk(path);
        changed = changed || step.changed;
        if (!step.more) {
          break;
        }
        if (shouldStop?.() === true) {
          return "stopped";
        }
      }
    } finally {
      this.releaseClaim(path);
    }
    return changed ? "updated" : "unchanged";
  }

  /** Takes a short claim on a file. False when another live process holds it. */
  private claim(path: string): boolean {
    return this.inWriteTransaction(() => {
      const now = this.now();
      const row = this.statement("SELECT claimed_by, claimed_until FROM session_files WHERE path = ?").get(path);
      if (row === undefined) {
        this.statement("INSERT INTO session_files (path, claimed_by, claimed_until) VALUES (?, ?, ?)").run(
          path,
          this.ownerId,
          now + CLAIM_MILLISECONDS,
        );
        return true;
      }
      const holder = optionalText(row.claimed_by);
      if (holder !== undefined && holder !== this.ownerId && integer(row.claimed_until) > now) {
        return false;
      }
      this.statement("UPDATE session_files SET claimed_by = ?, claimed_until = ? WHERE path = ?").run(
        this.ownerId,
        now + CLAIM_MILLISECONDS,
        path,
      );
      return true;
    });
  }

  private releaseClaim(path: string): void {
    this.inWriteTransaction(() => {
      this.statement(
        "UPDATE session_files SET claimed_by = NULL, claimed_until = 0 WHERE path = ? AND claimed_by = ?",
      ).run(path, this.ownerId);
    });
  }

  /**
   * Indexes up to BYTES_PER_TRANSACTION of new lines in one write transaction.
   * The stored offset is read inside the transaction, so a line can never be
   * indexed twice even if another process indexed the same file meanwhile.
   *
   * Starts again from the first byte when the indexed bytes may have changed:
   * the file was replaced, shrank, was written to without growing, or no longer
   * has the checkpoint bytes before the stored offset. Only a file that grew
   * and still has those bytes is treated as an append.
   */
  private indexNextChunk(path: string): { changed: boolean; more: boolean } {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return { changed: false, more: false };
    }
    try {
      return this.inWriteTransaction(() => {
        // Stat before reading. A write that lands during the read then leaves a stored
        // size and time older than the file's, and the next sync looks at the file again.
        const stats = fstatSync(fd, { bigint: true });
        const size = Number(stats.size);
        const identity = fileIdentity(stats);
        const modified = modificationTime(stats);
        const row = this.statement("SELECT * FROM session_files WHERE path = ?").get(path);
        if (row === undefined) {
          return { changed: false, more: false };
        }
        const fileId = integer(row.file_id);
        let offset = integer(row.indexed_bytes);
        let generation = integer(row.generation);
        const state: IndexedEntryState = {
          sessionId: text(row.session_id),
          cwd: text(row.cwd),
          sessionName: optionalText(row.session_name),
          lastEntryId: optionalText(row.last_entry_id),
          lastActivity: integer(row.last_activity),
        };

        const replaced = text(row.identity) !== identity;
        const shrank = size < offset;
        // An append makes a file longer. A file that was written to but did not grow had
        // existing bytes changed. They can be anywhere, so the checkpoint cannot clear it.
        const writtenInPlace =
          !replaced && offset > 0 && size <= integer(row.file_size) && modified !== text(row.modified_ns);
        const rewritten =
          !replaced && !shrank && !writtenInPlace && offset > 0 && checkpointDigest(fd, offset) !== text(row.checkpoint);
        let changed = false;
        if (replaced || shrank || writtenInPlace || rewritten) {
          this.clearFileContent(fileId);
          offset = 0;
          generation += 1;
          state.sessionId = "";
          state.cwd = "";
          state.sessionName = undefined;
          state.lastEntryId = undefined;
          state.lastActivity = 0;
          changed = true;
        }

        const batch = readCompleteLines(fd, offset, BYTES_PER_TRANSACTION);
        for (const line of batch.lines) {
          if (this.indexLine(fileId, line.offset, line.length, line.text, state)) {
            changed = true;
          }
        }

        this.statement(
          `UPDATE session_files SET identity = ?, file_size = ?, modified_ns = ?, generation = ?, indexed_bytes = ?,
             checkpoint = ?, session_id = ?, cwd = ?, session_name = ?, last_entry_id = ?, last_activity = ?,
             claimed_until = ?
           WHERE file_id = ?`,
        ).run(
          identity,
          size,
          modified,
          generation,
          batch.nextOffset,
          checkpointDigest(fd, batch.nextOffset),
          state.sessionId,
          state.cwd,
          state.sessionName ?? null,
          state.lastEntryId ?? null,
          state.lastActivity,
          this.now() + CLAIM_MILLISECONDS,
          fileId,
        );
        const more = batch.lines.length > 0 && batch.nextOffset < size;
        return { changed: changed || batch.lines.length > 0, more };
      });
    } finally {
      closeSync(fd);
    }
  }

  /** Records one JSONL line. Returns true when it added searchable items. */
  private indexLine(fileId: number, offset: number, length: number, lineText: string, state: IndexedEntryState): boolean {
    let entry: unknown;
    try {
      entry = JSON.parse(lineText);
    } catch {
      return false;
    }
    if (typeof entry !== "object" || entry === null) {
      return false;
    }
    const record = entry as Record<string, unknown>;
    if (record.type === "session") {
      state.sessionId = typeof record.id === "string" ? record.id : state.sessionId;
      state.cwd = typeof record.cwd === "string" ? record.cwd : state.cwd;
      return false;
    }
    if (typeof record.id !== "string") {
      return false;
    }
    state.lastEntryId = record.id;
    const parentId = typeof record.parentId === "string" ? record.parentId : null;
    this.statement("INSERT OR REPLACE INTO entry_parents (file_id, entry_id, parent_id) VALUES (?, ?, ?)").run(
      fileId,
      record.id,
      parentId,
    );
    if (record.type === "session_info") {
      state.sessionName = typeof record.name === "string" && record.name.trim() !== "" ? record.name : undefined;
      return false;
    }

    const items = extractSearchableItems(entry);
    for (const item of items) {
      const inserted = this.statement(
        `INSERT INTO items (file_id, entry_id, part, kind, tool_name, line_offset, line_length, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(fileId, item.entryId, item.part, item.kind, item.toolName ?? null, offset, length, item.timestamp);
      this.statement("INSERT INTO items_text (rowid, body) VALUES (?, ?)").run(inserted.lastInsertRowid, item.text);
      state.lastActivity = Math.max(state.lastActivity, item.timestamp);
    }
    return items.length > 0;
  }

  // ---------------------------------------------------------------------------
  // Searching

  /** Finds candidates with FTS, then verifies each against the real session text. */
  search(request: IndexSearchRequest): IndexSearchResult {
    const query = parseQuery(request.queryText);
    const patterns = termPatterns(query);
    const files = this.loadFiles();

    const kinds = ALL_KINDS.filter((kind) => kindAllowed(kind, query, request.roleFilter));
    if (kinds.length === 0) {
      return { hits: [], truncated: false, stopped: false };
    }
    let fileIds: number[] | undefined;
    if (query.cwd !== undefined) {
      const wanted = query.cwd;
      fileIds = [...files.entries()].filter(([, file]) => cwdMatches(file.cwd, wanted)).map(([fileId]) => fileId);
      if (fileIds.length === 0) {
        return { hits: [], truncated: false, stopped: false };
      }
    }

    const candidates = this.findCandidates(buildMatchExpression(query.terms), kinds, query.toolName, fileIds);
    const hits: SearchHit[] = [];
    const descriptors = new Map<number, number>();
    // Files that could not be opened. Each is tried once per search, not once per candidate.
    const unopenable = new Set<number>();
    let verifiedLines = 0;
    let truncated = candidates.length >= MAX_CANDIDATES;
    let stopped = false;

    try {
      for (let index = 0; index < candidates.length; index += 1) {
        if (hits.length >= request.limit || verifiedLines >= MAX_VERIFIED_LINES) {
          truncated = true;
          break;
        }
        if (index % 32 === 0 && request.shouldStop?.() === true) {
          stopped = true;
          break;
        }
        const candidate = candidates[index] as Candidate;
        const file = files.get(candidate.fileId);
        if (file === undefined) {
          continue;
        }
        const cacheKey = `${file.identity}:${file.generation}:${candidate.lineOffset}:${candidate.lineLength}`;
        let items = this.lineCache.get(cacheKey);
        if (items === undefined) {
          if (unopenable.has(candidate.fileId)) {
            continue;
          }
          verifiedLines += 1;
          items = this.readItems(file.path, candidate, descriptors, unopenable);
          if (items === undefined) {
            // Not remembered: the next search reads the line again.
            continue;
          }
          this.rememberLine(cacheKey, items);
        }
        const item = items.find((each) => each.part === candidate.part && each.entryId === candidate.entryId);
        if (item === undefined || !matchesItem(item, query, request.roleFilter, patterns)) {
          continue;
        }
        hits.push(this.toHit(candidate.fileId, file, item, patterns));
      }
    } finally {
      for (const fd of descriptors.values()) {
        closeSync(fd);
      }
    }
    return { hits, truncated, stopped };
  }

  private loadFiles(): Map<number, FileInfo> {
    const files = new Map<number, FileInfo>();
    const rows = this.statement(
      `SELECT file_id, path, identity, generation, session_id, cwd, session_name, last_entry_id, indexed_bytes
       FROM session_files`,
    ).all();
    for (const row of rows) {
      files.set(integer(row.file_id), {
        path: text(row.path),
        identity: text(row.identity),
        generation: integer(row.generation),
        sessionId: text(row.session_id),
        cwd: text(row.cwd),
        sessionName: optionalText(row.session_name),
        lastEntryId: optionalText(row.last_entry_id),
        indexedBytes: integer(row.indexed_bytes),
      });
    }
    return files;
  }

  private findCandidates(
    matchExpression: string | undefined,
    kinds: readonly ItemKind[],
    toolName: string | undefined,
    fileIds: number[] | undefined,
  ): Candidate[] {
    const conditions = [`kind IN (${kinds.map(() => "?").join(", ")})`];
    const parameters: Array<string | number> = [...kinds];
    if (toolName !== undefined) {
      // Same rule as toolNameMatches(): the whole name, or the part after the last "__".
      conditions.push("(lower(tool_name) = lower(?) OR substr(lower(tool_name), -length(?) - 2) = '__' || lower(?))");
      parameters.push(toolName, toolName, toolName);
    }
    if (matchExpression !== undefined) {
      conditions.push("item_id IN (SELECT rowid FROM items_text WHERE items_text MATCH ?)");
      parameters.push(matchExpression);
    }
    if (fileIds !== undefined) {
      conditions.push(`file_id IN (${fileIds.map(() => "?").join(", ")})`);
      parameters.push(...fileIds);
    }
    const sql = `SELECT file_id, entry_id, part, line_offset, line_length FROM items
      WHERE ${conditions.join(" AND ")}
      ORDER BY created_at DESC, item_id DESC
      LIMIT ${MAX_CANDIDATES}`;
    let rows: Row[];
    try {
      rows = this.db.prepare(sql).all(...parameters);
    } catch {
      // An FTS syntax edge case should mean "no candidates", not a crash.
      return [];
    }
    return rows.map((row) => ({
      fileId: integer(row.file_id),
      entryId: text(row.entry_id),
      part: integer(row.part),
      lineOffset: integer(row.line_offset),
      lineLength: integer(row.line_length),
    }));
  }

  /**
   * Reads a candidate's line back and extracts its items. Returns undefined,
   * not an empty list, when the file cannot be opened or the line cannot be
   * read or parsed: an empty list means the line has nothing searchable and is
   * safe to cache, a failure may be gone by the next search. A file that
   * cannot be opened is added to `unopenable`.
   */
  private readItems(
    path: string,
    candidate: Candidate,
    descriptors: Map<number, number>,
    unopenable: Set<number>,
  ): SearchableItem[] | undefined {
    let fd = descriptors.get(candidate.fileId);
    if (fd === undefined) {
      try {
        fd = openSync(path, "r");
      } catch {
        unopenable.add(candidate.fileId);
        return undefined;
      }
      descriptors.set(candidate.fileId, fd);
    }
    try {
      return extractSearchableItems(JSON.parse(readLineAt(fd, candidate.lineOffset, candidate.lineLength)));
    } catch {
      return undefined;
    }
  }

  private rememberLine(key: string, items: SearchableItem[]): void {
    this.lineCache.set(key, items);
    if (this.lineCache.size > LINE_CACHE_ENTRIES) {
      const oldest = this.lineCache.keys().next();
      if (oldest.done !== true) {
        this.lineCache.delete(oldest.value);
      }
    }
  }

  /**
   * Entry ids on the branch pi opens for a file: the path from the last entry
   * in the file up to the root, because pi sets the leaf to the last entry.
   */
  private activeBranch(fileId: number, file: FileInfo): Set<string> {
    const key = `${fileId}:${file.generation}:${file.indexedBytes}`;
    const cached = this.activeBranchCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const parents = new Map<string, string | null>();
    const rows = this.statement("SELECT entry_id, parent_id FROM entry_parents WHERE file_id = ?").all(fileId);
    for (const row of rows) {
      parents.set(text(row.entry_id), optionalText(row.parent_id) ?? null);
    }
    const branch = new Set<string>();
    let cursor = file.lastEntryId;
    while (cursor !== undefined && !branch.has(cursor)) {
      branch.add(cursor);
      const parent = parents.get(cursor);
      cursor = parent ?? undefined;
    }
    if (this.activeBranchCache.size > 500) {
      this.activeBranchCache.clear();
    }
    this.activeBranchCache.set(key, branch);
    return branch;
  }

  private toHit(fileId: number, file: FileInfo, item: SearchableItem, patterns: RegExp[]): SearchHit {
    const window = windowAroundMatch(item.text, patterns);
    const hit: SearchHit = {
      sessionFile: file.path,
      sessionId: file.sessionId,
      cwd: file.cwd,
      entryId: item.entryId,
      part: item.part,
      kind: item.kind,
      timestamp: item.timestamp,
      onActiveBranch: this.activeBranch(fileId, file).has(item.entryId),
      text: window.text,
      clippedStart: window.clippedStart,
      clippedEnd: window.clippedEnd,
      fuzzy: false,
    };
    if (file.sessionName !== undefined) {
      hit.sessionName = file.sessionName;
    }
    if (item.toolName !== undefined) {
      hit.toolName = item.toolName;
    }
    return hit;
  }

  /** Counts for diagnostics and tests. */
  stats(): { files: number; items: number } {
    const files = integer(this.statement("SELECT count(*) AS n FROM session_files").get()?.n);
    const items = integer(this.statement("SELECT count(*) AS n FROM items").get()?.n);
    return { files, items };
  }
}
