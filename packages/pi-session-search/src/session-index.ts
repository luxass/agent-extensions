/**
 * The /find-all index: a SQLite database with a contentless FTS5 trigram table.
 *
 * The index never stores message text. Each searchable item keeps the byte
 * range of its session-file line, and search reads that line back to verify
 * the hit and build the preview (see index-search.ts). The FTS table holds the
 * trigrams of each item's case-folded text (see foldForIndex()), so any
 * substring of three or more characters narrows the candidates, mid-word
 * included. Shorter terms fall back to verifying the most recent items, and
 * the result says it was truncated when that bound was reached.
 *
 * Several pi processes can share the database: every write runs in a
 * BEGIN IMMEDIATE transaction that rereads the file's indexed offset first, so
 * no line is indexed twice. Each search reads one consistent snapshot inside a
 * read transaction.
 *
 * Loaded by the index worker, which strips types itself: type annotations only, and no Pi packages.
 */

import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import {
  fileIdentity,
  type IndexedFileRecord,
  type IndexedItemRequest,
  indexedBytesIntact,
  type IndexSearchRequest,
  type IndexSearchResult,
  integer,
  modificationTime,
  optionalText,
  readIndexedItemText,
  type SearchDatabase,
  searchIndex,
  text,
} from "./index-search.ts";
import { checkpointDigest, readCompleteLines } from "./jsonl-reader.ts";
import { foldForIndex } from "./query.ts";
import { extractSearchableItems } from "./searchable-text.ts";

export {
  buildMatchExpression,
  type IndexedItemRequest,
  type IndexSearchRequest,
  type IndexSearchResult,
} from "./index-search.ts";

/** Bump when the tables change. An index with another version is dropped and rebuilt. */
const SCHEMA_VERSION = "4";

/**
 * The stored format: the schema version plus the Unicode version that
 * foldForIndex() used. A Node.js upgrade can change case mappings, and text
 * folded the old way could hide matches, so either change rebuilds the index.
 */
const INDEX_FORMAT = `${SCHEMA_VERSION}+unicode-${process.versions.unicode}`;

/** Bytes of session file read per write transaction, to keep lock times short. */
const BYTES_PER_TRANSACTION = 4 * 1024 * 1024;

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
  epoch TEXT NOT NULL DEFAULT '',
  indexed_bytes INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  session_name TEXT,
  last_entry_id TEXT,
  last_activity INTEGER NOT NULL DEFAULT 0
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
  tool_name_key TEXT,
  tool_name_tail TEXT,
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
  detail = none,
  tokenize = 'trigram case_sensitive 1'
);
`;

const DROP_SQL = `
DROP TABLE IF EXISTS items_text;
DROP TABLE IF EXISTS items;
DROP TABLE IF EXISTS entry_parents;
DROP TABLE IF EXISTS session_files;
DROP TABLE IF EXISTS index_meta;
`;

/**
 * The keys toolNameMatches() compares: the whole name lowercased, and the
 * lowercased part after the last `__`. Stored per item so SQL can filter by
 * tool with the same Unicode lowercasing as JavaScript.
 */
function toolNameKeys(toolName: string | undefined): { key: string | null; tail: string | null } {
  if (toolName === undefined) {
    return { key: null, tail: null };
  }
  const key = toolName.toLowerCase();
  const separator = key.lastIndexOf("__");
  return { key, tail: separator >= 0 ? key.slice(separator + 2) : null };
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
  return [...found.entries()].toSorted((left, right) => right[1] - left[1]).map(([path]) => path);
}

export type FileSyncResult = "unchanged" | "updated" | "stopped" | "missing";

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
  failed: number;
  stopped: boolean;
}

interface IndexedEntryState {
  sessionId: string;
  cwd: string;
  sessionName: string | undefined;
  lastEntryId: string | undefined;
  lastActivity: number;
}

export class SessionIndex {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly searchDatabase: SearchDatabase = {
    statement: (sql) => this.statement(sql),
    activeBranches: new Map(),
  };

  constructor(databasePath: string) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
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
        const row = this.db
          .prepare("SELECT value FROM index_meta WHERE key = 'schema_version'")
          .get();
        if (row !== undefined && text(row.value) === INDEX_FORMAT) {
          return;
        }
        this.db.exec(DROP_SQL);
      }
      this.db.exec(SCHEMA_SQL);
      this.db
        .prepare("INSERT OR REPLACE INTO index_meta (key, value) VALUES ('schema_version', ?)")
        .run(INDEX_FORMAT);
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

  /**
   * Runs `work` in a read transaction. In WAL mode every read inside sees one
   * snapshot, even while other processes commit, and does not block them.
   */
  private inReadTransaction<T>(work: () => T): T {
    this.db.exec("BEGIN");
    try {
      return work();
    } finally {
      if (this.db.isTransaction) {
        this.db.exec("COMMIT");
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Indexing

  /** Brings the index up to date with the session files below `roots`. */
  sync(roots: readonly string[], options: SyncOptions = {}): SyncSummary {
    const summary: SyncSummary = {
      files: 0,
      updated: 0,
      removed: 0,
      failed: 0,
      stopped: false,
    };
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
    this.statement(
      "DELETE FROM items_text WHERE rowid IN (SELECT item_id FROM items WHERE file_id = ?)",
    ).run(fileId);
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
    const row = this.statement(
      "SELECT identity, modified_ns, indexed_bytes FROM session_files WHERE path = ?",
    ).get(path);
    if (
      row !== undefined &&
      text(row.identity) === fileIdentity(stats) &&
      text(row.modified_ns) === modificationTime(stats) &&
      integer(row.indexed_bytes) === Number(stats.size)
    ) {
      return "unchanged";
    }
    let changed = false;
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
    return changed ? "updated" : "unchanged";
  }

  /**
   * Indexes up to BYTES_PER_TRANSACTION of new lines in one write transaction.
   * The stored offset is read inside the transaction, so a line can never be
   * indexed twice even if another process indexed the same file meanwhile.
   *
   * Starts again from the first byte, with a new epoch, unless
   * indexedBytesIntact() says the indexed bytes are unchanged. Only a file that
   * grew and still has the checkpoint bytes is treated as an append.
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
        // A new row has an empty epoch, so the code below indexes it from the start.
        this.statement("INSERT OR IGNORE INTO session_files (path) VALUES (?)").run(path);
        const row = this.statement("SELECT * FROM session_files WHERE path = ?").get(path);
        if (row === undefined) {
          return { changed: false, more: false };
        }
        const fileId = integer(row.file_id);
        const record: IndexedFileRecord = {
          identity: text(row.identity),
          fileSize: integer(row.file_size),
          modifiedNs: text(row.modified_ns),
          indexedBytes: integer(row.indexed_bytes),
          checkpoint: text(row.checkpoint),
        };
        let offset = record.indexedBytes;
        let epoch = text(row.epoch);
        const state: IndexedEntryState = {
          sessionId: text(row.session_id),
          cwd: text(row.cwd),
          sessionName: optionalText(row.session_name),
          lastEntryId: optionalText(row.last_entry_id),
          lastActivity: integer(row.last_activity),
        };

        let changed = false;
        if (epoch === "" || !indexedBytesIntact(record, stats, fd, false)) {
          this.clearFileContent(fileId);
          offset = 0;
          epoch = randomUUID();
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
          `UPDATE session_files SET identity = ?, file_size = ?, modified_ns = ?, epoch = ?, indexed_bytes = ?,
             checkpoint = ?, session_id = ?, cwd = ?, session_name = ?, last_entry_id = ?, last_activity = ?
           WHERE file_id = ?`,
        ).run(
          fileIdentity(stats),
          size,
          modificationTime(stats),
          epoch,
          batch.nextOffset,
          checkpointDigest(fd, batch.nextOffset),
          state.sessionId,
          state.cwd,
          state.sessionName ?? null,
          state.lastEntryId ?? null,
          state.lastActivity,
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
  private indexLine(
    fileId: number,
    offset: number,
    length: number,
    lineText: string,
    state: IndexedEntryState,
  ): boolean {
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
    this.statement(
      "INSERT OR REPLACE INTO entry_parents (file_id, entry_id, parent_id) VALUES (?, ?, ?)",
    ).run(fileId, record.id, parentId);
    if (record.type === "session_info") {
      state.sessionName =
        typeof record.name === "string" && record.name.trim() !== "" ? record.name : undefined;
      return false;
    }

    const items = extractSearchableItems(entry);
    for (const item of items) {
      const toolKeys = toolNameKeys(item.toolName);
      const inserted = this.statement(
        `INSERT INTO items (file_id, entry_id, part, kind, tool_name, tool_name_key, tool_name_tail,
           line_offset, line_length, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        fileId,
        item.entryId,
        item.part,
        item.kind,
        item.toolName ?? null,
        toolKeys.key,
        toolKeys.tail,
        offset,
        length,
        item.timestamp,
      );
      this.statement("INSERT INTO items_text (rowid, body) VALUES (?, ?)").run(
        inserted.lastInsertRowid,
        foldForIndex(item.text),
      );
      state.lastActivity = Math.max(state.lastActivity, item.timestamp);
    }
    return items.length > 0;
  }

  // ---------------------------------------------------------------------------
  // Searching

  /** Searches one consistent snapshot of the index. See searchIndex(). */
  search(request: IndexSearchRequest): IndexSearchResult {
    return this.inReadTransaction(() => searchIndex(this.searchDatabase, request));
  }

  /** The full text of one indexed item, if its file still holds it. See readIndexedItemText(). */
  readItem(request: IndexedItemRequest): string | undefined {
    return this.inReadTransaction(() => readIndexedItemText(this.searchDatabase, request));
  }

  /** Counts for diagnostics and tests. */
  stats(): { files: number; items: number } {
    const files = integer(this.statement("SELECT count(*) AS n FROM session_files").get()?.n);
    const items = integer(this.statement("SELECT count(*) AS n FROM items").get()?.n);
    return { files, items };
  }
}
