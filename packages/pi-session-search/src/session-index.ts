/**
 * The /find-all index: a SQLite database with a contentless FTS5 trigram table.
 *
 * The index never stores message text. Each searchable item keeps the byte
 * range of its session-file line, and search reads that line back to verify
 * the hit and build the preview. The FTS table holds the trigrams of each
 * item's case-folded text (see foldForIndex()), so any substring of three or
 * more characters narrows the candidates, mid-word included. Shorter terms
 * fall back to verifying the most recent items, and the result says it was
 * truncated when that bound was reached.
 *
 * Several pi processes can share the database: every write runs in a
 * BEGIN IMMEDIATE transaction that rereads the file's indexed offset first,
 * and a short claim keeps two processes off one file. Each search reads one
 * consistent snapshot inside a read transaction.
 *
 * Runs only in the index worker: erasable TypeScript only, no pi imports.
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
import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";

import { type SearchHit, windowAroundMatch } from "./hits.ts";
import { checkpointDigest, readCompleteLines, readLineAt } from "./jsonl-reader.ts";
import {
  cwdMatches,
  foldForIndex,
  kindAllowed,
  matchesItem,
  parseQuery,
  type ParsedQuery,
  type RoleFilter,
  termPatterns,
} from "./query.ts";
import { extractSearchableItems, type ItemKind, type SearchableItem } from "./searchable-text.ts";

/** Bump when the tables change. An index with another version is dropped and rebuilt. */
const SCHEMA_VERSION = "3";

/**
 * The stored format: the schema version plus the Unicode version that
 * foldForIndex() used. A Node.js upgrade can change case mappings, and text
 * folded the old way could hide matches, so either change rebuilds the index.
 */
const INDEX_FORMAT = `${SCHEMA_VERSION}+unicode-${process.versions.unicode}`;

/** Bytes of session file read per write transaction, to keep lock times short. */
const BYTES_PER_TRANSACTION = 4 * 1024 * 1024;

/** How long a claim on a file lasts unless renewed. Covers crashed processes. */
const CLAIM_MILLISECONDS = 60_000;

/** Upper bound of candidate rows one search looks at. */
const MAX_CANDIDATES = 20_000;

/** Upper bound of candidate lines read back from disk for one search. */
const MAX_VERIFIED_LINES = 4_000;

/** Parsed lines kept between searches, so typing more letters stays fast. */
const LINE_CACHE_ENTRIES = 3_000;

/** Upper bound of item text, in UTF-16 code units, kept in the line cache. */
const LINE_CACHE_CHARS = 32 * 1024 * 1024;

/** Session files one search keeps open at a time. Others are opened again when needed. */
const OPEN_FILES_PER_SEARCH = 64;

/**
 * Upper bound of trigrams looked up for one term. A longer term uses evenly
 * spread trigrams. Fewer trigrams only loosen the candidates, never lose one.
 */
const MAX_TRIGRAMS_PER_TERM = 24;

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
  epoch TEXT NOT NULL DEFAULT '',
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

/** What the index recorded about a file's bytes when it last indexed it. */
interface IndexedFileRecord {
  identity: string;
  fileSize: number;
  modifiedNs: string;
  indexedBytes: number;
  checkpoint: string;
}

/**
 * True when the bytes the index covers are still the same in the open file,
 * so indexed offsets are valid and only appended bytes may be new.
 *
 * False when the file was replaced, shrank below the indexed offset, was
 * written to without growing, or no longer has the checkpoint bytes before the
 * indexed offset. With `trustUnchangedStat`, a file whose size and
 * modification time are both unchanged counts as intact without reading it.
 */
function indexedBytesIntact(
  record: IndexedFileRecord,
  stats: BigIntStats,
  fd: number,
  trustUnchangedStat: boolean,
): boolean {
  if (record.identity !== fileIdentity(stats)) {
    return false;
  }
  const size = Number(stats.size);
  if (size < record.indexedBytes) {
    return false;
  }
  if (record.indexedBytes === 0) {
    return true;
  }
  const modified = modificationTime(stats);
  if (trustUnchangedStat && size === record.fileSize && modified === record.modifiedNs) {
    return true;
  }
  // An append makes a file longer. A file that was written to but did not grow had
  // existing bytes changed. They can be anywhere, so the checkpoint cannot clear it.
  if (size <= record.fileSize && modified !== record.modifiedNs) {
    return false;
  }
  return checkpointDigest(fd, record.indexedBytes) === record.checkpoint;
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

/** Picks `count` indexes spread evenly over 0..total-1, always including both ends. */
function spreadIndexes(total: number, count: number): number[] {
  if (total <= count) {
    return Array.from({ length: total }, (_, index) => index);
  }
  const picked = new Set<number>();
  for (let step = 0; step < count; step += 1) {
    picked.add(Math.round((step * (total - 1)) / (count - 1)));
  }
  return [...picked];
}

/**
 * Turns query terms into an FTS5 expression that finds candidates: every
 * trigram of every folded term, joined with AND. A term that matches an item
 * has all its trigrams in the item, so no match is lost. Phrases, punctuation,
 * and mid-word terms need no special case because trigrams cover every
 * character. Terms shorter than three characters after folding are left to
 * the exact check. Returns undefined when no term has a trigram.
 */
export function buildMatchExpression(terms: readonly string[]): string | undefined {
  const trigrams = new Set<string>();
  for (const term of terms) {
    const characters = Array.from(foldForIndex(term));
    const windows = characters.length - 2;
    if (windows <= 0) {
      continue;
    }
    for (const start of spreadIndexes(windows, MAX_TRIGRAMS_PER_TERM)) {
      trigrams.add(characters.slice(start, start + 3).join(""));
    }
  }
  if (trigrams.size === 0) {
    return undefined;
  }
  return [...trigrams].map((trigram) => `"${trigram.replaceAll('"', '""')}"`).join(" AND ");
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
  /** Checked before each candidate. Return true to abandon the search. */
  shouldStop?: () => boolean;
}

export interface IndexSearchResult {
  hits: SearchHit[];
  /**
   * True when more matches may exist than were returned or verified: the
   * limit was reached, or the search stopped at its bound of candidates or
   * lines read, which short terms without trigrams reach most often.
   */
  truncated: boolean;
  /** True when shouldStop ended the search early. */
  stopped: boolean;
}

interface FileInfo extends IndexedFileRecord {
  path: string;
  /**
   * Random id given each time the file is indexed from the start, and to every
   * new row. Never reused, so cache keys that include it cannot outlive a
   * rewrite, a delete, or a new file that reuses the same row id or inode.
   */
  epoch: string;
  sessionId: string;
  cwd: string;
  sessionName: string | undefined;
  lastEntryId: string | undefined;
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

/**
 * Parsed session lines, least recently used first. Bounded both by entries
 * and by total text, because one tool result line can hold megabytes.
 */
class LineCache {
  private readonly entries = new Map<string, { items: SearchableItem[]; chars: number }>();
  private chars = 0;

  get(key: string): SearchableItem[] | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.items;
  }

  set(key: string, items: SearchableItem[]): void {
    const chars = items.reduce((total, item) => total + item.text.length, 0);
    if (chars > LINE_CACHE_CHARS / 4) {
      return;
    }
    this.delete(key);
    this.entries.set(key, { items, chars });
    this.chars += chars;
    while (this.entries.size > LINE_CACHE_ENTRIES || this.chars > LINE_CACHE_CHARS) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) {
        break;
      }
      this.delete(oldest.value);
    }
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      this.entries.delete(key);
      this.chars -= entry.chars;
    }
  }
}

/** A session file as one search sees it. */
interface FileAccess {
  /**
   * True when the file on disk still holds the bytes the snapshot indexed, so
   * cached lines for it are valid. False when it changed in a way the index
   * has not caught up with: its lines are then read from disk and not cached.
   */
  trusted: boolean;
}

/**
 * The session files one search reads. Checks each file once against the
 * snapshot, and keeps a bounded number of descriptors open so a search over
 * thousands of files cannot run out of them.
 */
class SearchFiles {
  private readonly checked = new Map<number, FileAccess | null>();
  private readonly open = new Map<number, number>();

  /** Checks a file on first use. Undefined when it cannot be opened in this search. */
  access(fileId: number, file: FileInfo): FileAccess | undefined {
    const known = this.checked.get(fileId);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const fd = this.openFile(fileId, file);
    if (fd === undefined) {
      return undefined;
    }
    let access: FileAccess;
    try {
      access = { trusted: indexedBytesIntact(file, fstatSync(fd, { bigint: true }), fd, true) };
    } catch {
      access = { trusted: false };
    }
    this.checked.set(fileId, access);
    return access;
  }

  /** A descriptor for a file that access() accepted. */
  descriptor(fileId: number, file: FileInfo): number | undefined {
    const fd = this.open.get(fileId);
    if (fd !== undefined) {
      this.open.delete(fileId);
      this.open.set(fileId, fd);
      return fd;
    }
    const reopened = this.openFile(fileId, file);
    const access = this.checked.get(fileId);
    if (reopened !== undefined && access !== undefined && access !== null && access.trusted) {
      // The file may have been replaced since the first check. Stop trusting it if so.
      try {
        access.trusted = indexedBytesIntact(
          file,
          fstatSync(reopened, { bigint: true }),
          reopened,
          true,
        );
      } catch {
        access.trusted = false;
      }
    }
    return reopened;
  }

  close(): void {
    for (const fd of this.open.values()) {
      closeSync(fd);
    }
    this.open.clear();
  }

  private openFile(fileId: number, file: FileInfo): number | undefined {
    let fd: number;
    try {
      fd = openSync(file.path, "r");
    } catch {
      // Tried once per search, not once per candidate.
      this.checked.set(fileId, null);
      return undefined;
    }
    this.open.set(fileId, fd);
    if (this.open.size > OPEN_FILES_PER_SEARCH) {
      const oldest = this.open.entries().next();
      if (oldest.done !== true) {
        this.open.delete(oldest.value[0]);
        closeSync(oldest.value[1]);
      }
    }
    return fd;
  }
}

export class SessionIndex {
  private readonly db: DatabaseSync;
  private readonly ownerId: string;
  private readonly now: () => number;
  private readonly lineCache = new LineCache();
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
      busy: 0,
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
      const row = this.statement(
        "SELECT claimed_by, claimed_until FROM session_files WHERE path = ?",
      ).get(path);
      if (row === undefined) {
        this.statement(
          "INSERT INTO session_files (path, epoch, claimed_by, claimed_until) VALUES (?, ?, ?, ?)",
        ).run(path, randomUUID(), this.ownerId, now + CLAIM_MILLISECONDS);
        return true;
      }
      const holder = optionalText(row.claimed_by);
      if (holder !== undefined && holder !== this.ownerId && integer(row.claimed_until) > now) {
        return false;
      }
      this.statement(
        "UPDATE session_files SET claimed_by = ?, claimed_until = ? WHERE path = ?",
      ).run(this.ownerId, now + CLAIM_MILLISECONDS, path);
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
             checkpoint = ?, session_id = ?, cwd = ?, session_name = ?, last_entry_id = ?, last_activity = ?,
             claimed_until = ?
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

  /**
   * Finds candidates with the trigram index, newest first, then verifies each
   * against the real session text with the same rules as /find.
   */
  search(request: IndexSearchRequest): IndexSearchResult {
    const query = parseQuery(request.queryText);
    const kinds = ALL_KINDS.filter((kind) => kindAllowed(kind, query, request.roleFilter));
    if (kinds.length === 0) {
      return { hits: [], truncated: false, stopped: false };
    }
    return this.inReadTransaction(() => this.searchSnapshot(request, query, kinds));
  }

  private searchSnapshot(
    request: IndexSearchRequest,
    query: ParsedQuery,
    kinds: readonly ItemKind[],
  ): IndexSearchResult {
    const patterns = termPatterns(query);
    const files = this.loadFiles();
    let fileIds: number[] | undefined;
    if (query.cwd !== undefined) {
      const wanted = query.cwd;
      fileIds = [...files.entries()]
        .filter(([, file]) => cwdMatches(file.cwd, wanted))
        .map(([fileId]) => fileId);
      if (fileIds.length === 0) {
        return { hits: [], truncated: false, stopped: false };
      }
    }

    const candidates = this.candidates(
      buildMatchExpression(query.terms),
      kinds,
      query.toolName,
      fileIds,
    );
    const searchFiles = new SearchFiles();
    const hits: SearchHit[] = [];
    let examined = 0;
    let verifiedLines = 0;
    let truncated = false;
    let stopped = false;

    try {
      for (;;) {
        if (request.shouldStop?.() === true) {
          stopped = true;
          break;
        }
        const next = candidates.next();
        if (next.done === true) {
          break;
        }
        if (
          hits.length >= request.limit ||
          verifiedLines >= MAX_VERIFIED_LINES ||
          examined >= MAX_CANDIDATES
        ) {
          truncated = true;
          break;
        }
        examined += 1;
        const candidate = next.value;
        const file = files.get(candidate.fileId);
        if (file === undefined) {
          continue;
        }
        const access = searchFiles.access(candidate.fileId, file);
        if (access === undefined) {
          continue;
        }
        // Only lines of a file that still holds the indexed bytes are cached. The epoch
        // keeps keys from matching after a rewrite, a delete, or a reused row id.
        const cacheKey = access.trusted
          ? `${candidate.fileId}:${file.epoch}:${candidate.lineOffset}:${candidate.lineLength}`
          : undefined;
        let items = cacheKey === undefined ? undefined : this.lineCache.get(cacheKey);
        if (items === undefined) {
          verifiedLines += 1;
          const fd = searchFiles.descriptor(candidate.fileId, file);
          items = fd === undefined ? undefined : readItemsAt(fd, candidate);
          if (items === undefined) {
            // Not remembered: the next search reads the line again.
            continue;
          }
          if (cacheKey !== undefined && access.trusted) {
            this.lineCache.set(cacheKey, items);
          }
        }
        const item = items.find(
          (each) => each.part === candidate.part && each.entryId === candidate.entryId,
        );
        if (item === undefined || !matchesItem(item, query, request.roleFilter, patterns)) {
          continue;
        }
        hits.push(this.toHit(candidate.fileId, file, item, patterns));
      }
    } finally {
      candidates.return(undefined);
      searchFiles.close();
    }
    return { hits, truncated, stopped };
  }

  private loadFiles(): Map<number, FileInfo> {
    const files = new Map<number, FileInfo>();
    const rows = this.statement(
      `SELECT file_id, path, identity, file_size, modified_ns, epoch, indexed_bytes, checkpoint,
         session_id, cwd, session_name, last_entry_id
       FROM session_files`,
    ).all();
    for (const row of rows) {
      files.set(integer(row.file_id), {
        path: text(row.path),
        identity: text(row.identity),
        fileSize: integer(row.file_size),
        modifiedNs: text(row.modified_ns),
        epoch: text(row.epoch),
        indexedBytes: integer(row.indexed_bytes),
        checkpoint: text(row.checkpoint),
        sessionId: text(row.session_id),
        cwd: text(row.cwd),
        sessionName: optionalText(row.session_name),
        lastEntryId: optionalText(row.last_entry_id),
      });
    }
    return files;
  }

  /**
   * Streams candidate items, newest first, so a search that fills its limit
   * early never reads the rest. Kind and tool filters run in SQL. If FTS
   * rejects the expression, falls back to all items that pass the filters:
   * slower and bounded, but never silently empty.
   */
  private *candidates(
    matchExpression: string | undefined,
    kinds: readonly ItemKind[],
    toolName: string | undefined,
    fileIds: number[] | undefined,
  ): Generator<Candidate, void, undefined> {
    let rows = this.candidateRows(matchExpression, kinds, toolName, fileIds);
    try {
      let next: IteratorResult<Row>;
      try {
        next = rows.next();
      } catch (error) {
        if (matchExpression === undefined) {
          throw error;
        }
        rows = this.candidateRows(undefined, kinds, toolName, fileIds);
        next = rows.next();
      }
      while (next.done !== true) {
        const row = next.value;
        yield {
          fileId: integer(row.file_id),
          entryId: text(row.entry_id),
          part: integer(row.part),
          lineOffset: integer(row.line_offset),
          lineLength: integer(row.line_length),
        };
        next = rows.next();
      }
    } finally {
      rows.return?.();
    }
  }

  private candidateRows(
    matchExpression: string | undefined,
    kinds: readonly ItemKind[],
    toolName: string | undefined,
    fileIds: number[] | undefined,
  ): Iterator<Row> {
    const conditions = [`kind IN (${kinds.map(() => "?").join(", ")})`];
    const parameters: Array<string | number> = [...kinds];
    if (toolName !== undefined) {
      // Same rule as toolNameMatches(): the whole name, or the part after the last "__".
      const wanted = toolName.toLowerCase();
      conditions.push("(tool_name_key = ? OR tool_name_tail = ?)");
      parameters.push(wanted, wanted);
    }
    if (matchExpression !== undefined) {
      conditions.push("item_id IN (SELECT rowid FROM items_text WHERE items_text MATCH ?)");
      parameters.push(matchExpression);
    }
    if (fileIds !== undefined) {
      // json_each() keeps the statement within SQLite's limit on bound parameters.
      conditions.push("file_id IN (SELECT value FROM json_each(?))");
      parameters.push(JSON.stringify(fileIds));
    }
    const sql = `SELECT file_id, entry_id, part, line_offset, line_length FROM items
      WHERE ${conditions.join(" AND ")}
      ORDER BY created_at DESC, item_id DESC`;
    return this.statement(sql).iterate(...parameters);
  }

  /**
   * Entry ids on the branch pi opens for a file: the path from the last entry
   * in the file up to the root, because pi sets the leaf to the last entry.
   */
  private activeBranch(fileId: number, file: FileInfo): Set<string> {
    // Within one epoch a file only grows, so the indexed length identifies its entries.
    const key = `${fileId}:${file.epoch}:${file.indexedBytes}`;
    const cached = this.activeBranchCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const parents = new Map<string, string | null>();
    const rows = this.statement(
      "SELECT entry_id, parent_id FROM entry_parents WHERE file_id = ?",
    ).all(fileId);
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

  private toHit(
    fileId: number,
    file: FileInfo,
    item: SearchableItem,
    patterns: RegExp[],
  ): SearchHit {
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

/**
 * Reads a candidate's line back and extracts its items. Returns undefined,
 * not an empty list, when the line cannot be read or parsed: an empty list
 * means the line has nothing searchable and is safe to cache, a failure may be
 * gone by the next search.
 */
function readItemsAt(fd: number, candidate: Candidate): SearchableItem[] | undefined {
  try {
    return extractSearchableItems(
      JSON.parse(readLineAt(fd, candidate.lineOffset, candidate.lineLength)),
    );
  } catch {
    return undefined;
  }
}
