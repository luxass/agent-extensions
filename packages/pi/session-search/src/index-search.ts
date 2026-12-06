/**
 * Searching the /find-all index: candidate retrieval through the FTS5 trigram
 * table, verification against the session files, and hit building.
 *
 * The index never stores message text, so each candidate's line is read back
 * from disk at its stored byte range. A file is read only while it still holds
 * the bytes the index covers (see indexedBytesIntact()), and each line must
 * still hold the indexed item, so a search never shows text that is no longer
 * in the file.
 *
 * Loaded by the index worker, which strips types itself: type annotations only, and no Pi packages.
 */

import { closeSync, fstatSync, openSync, type BigIntStats } from "node:fs";
import type { SQLOutputValue, StatementSync } from "node:sqlite";

import { type SearchHit, windowAroundMatch } from "./hits.ts";
import { checkpointDigest, readLineAt } from "./jsonl-reader.ts";
import {
  cwdMatches,
  foldForIndex,
  kindAllowed,
  matchesItem,
  parseQuery,
  resolveTimeRange,
  type RoleFilter,
  sessionNameMatches,
  termPatterns,
  type TimeRange,
} from "./query.ts";
import { extractSearchableItems, type ItemKind, type SearchableItem } from "./searchable-text.ts";

/** Upper bound of candidate rows one search looks at. */
const MAX_CANDIDATES = 20_000;

/** Upper bound of candidate lines read back from disk for one search. */
const MAX_VERIFIED_LINES = 4_000;

/**
 * Upper bound of trigrams looked up for one term. A longer term uses evenly
 * spread trigrams. Fewer trigrams only loosen the candidates, never lose one.
 */
const MAX_TRIGRAMS_PER_TERM = 24;

/** Active branches kept between searches before the cache is cleared. */
const ACTIVE_BRANCH_CACHE_ENTRIES = 500;

const ALL_KINDS: readonly ItemKind[] = ["user", "assistant", "toolCall", "toolResult", "shell"];

export function text(value: SQLOutputValue | undefined): string {
  return typeof value === "string" ? value : "";
}

export function optionalText(value: SQLOutputValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function integer(value: SQLOutputValue | undefined): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  return 0;
}

export function fileIdentity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`;
}

/**
 * The modification time as `session_files.modified_ns` keeps it: whole
 * nanoseconds, as text because they do not fit a JavaScript number. It is only
 * compared for equality, to tell whether the file was written to since.
 */
export function modificationTime(stats: BigIntStats): string {
  return stats.mtimeNs.toString();
}

/** What the index recorded about a file's bytes when it last indexed it. */
export interface IndexedFileRecord {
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
export function indexedBytesIntact(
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

export interface IndexSearchRequest {
  queryText: string;
  roleFilter: RoleFilter;
  limit: number;
  /**
   * Milliseconds since the epoch that relative since: and until: values count
   * back from. The main thread sends it, so the worker never reads the clock.
   */
  now: number;
  /**
   * Most hits kept per session file. Once a file has this many, its later
   * candidates are skipped without reading their lines. Undefined for no cap.
   */
  perSessionLimit?: number;
  /**
   * Session file left out of the results, so the limit fills from other
   * sessions. The picker lists the open session from memory instead.
   */
  excludeSessionFile?: string;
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
  /**
   * Session files that reached perSessionLimit and still had candidates left,
   * which the search skipped. Their matches may go past the hits returned.
   * Independent of `truncated`, which only means the search stopped early.
   */
  sessionsWithMore: string[];
  /** True when shouldStop ended the search early. */
  stopped: boolean;
}

/** What a search needs from the open index. */
export interface SearchDatabase {
  /** A prepared statement for `sql`, reused between calls. */
  statement(sql: string): StatementSync;
  /** Active branches by file, epoch, and indexed length. Kept between searches. */
  activeBranches: Map<string, Set<string>>;
}

interface FileInfo extends IndexedFileRecord {
  path: string;
  /** Random id given each time the file is indexed from the start. Never reused. */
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

/**
 * Finds candidates with the trigram index, newest first, then verifies each
 * against the real session text with the same rules as /find. Call it inside
 * a read transaction so the whole search sees one snapshot.
 *
 * With perSessionLimit, a long session cannot fill the whole limit: once a
 * file has that many hits, its later candidates are skipped before their
 * lines are read. Skipped candidates still count toward the bound of
 * candidates, but not toward the bound of lines read.
 */
export function searchIndex(
  database: SearchDatabase,
  request: IndexSearchRequest,
): IndexSearchResult {
  const query = parseQuery(request.queryText);
  const kinds = ALL_KINDS.filter((kind) => kindAllowed(kind, query, request.roleFilter));
  if (kinds.length === 0) {
    return { hits: [], truncated: false, sessionsWithMore: [], stopped: false };
  }
  const patterns = termPatterns(query);
  const files = loadFiles(database);
  let fileIds: number[] | undefined;
  // cwd: and name: are checked against session metadata, before any line is read.
  if (query.cwd !== undefined || query.name !== undefined) {
    const wantedCwd = query.cwd;
    const wantedName = query.name;
    fileIds = [...files.entries()]
      .filter(
        ([, file]) =>
          (wantedCwd === undefined || cwdMatches(file.cwd, wantedCwd)) &&
          (wantedName === undefined || sessionNameMatches(file.sessionName, wantedName)),
      )
      .map(([fileId]) => fileId);
    if (fileIds.length === 0) {
      return { hits: [], truncated: false, sessionsWithMore: [], stopped: false };
    }
  }

  const excludedFileIds: number[] = [];
  if (request.excludeSessionFile !== undefined) {
    for (const [fileId, file] of files) {
      if (file.path === request.excludeSessionFile) {
        excludedFileIds.push(fileId);
      }
    }
  }

  const candidates = candidateRows(database, {
    matchExpression: buildMatchExpression(query.terms),
    kinds,
    toolName: query.toolName,
    fileIds,
    excludedFileIds,
    timeRange: resolveTimeRange(query, request.now),
  });
  // Each file is opened once per search. Undefined marks a file that cannot be
  // opened or no longer holds the indexed bytes; its candidates are skipped.
  const openFiles = new Map<number, number | undefined>();
  const hits: SearchHit[] = [];
  const perSessionLimit = request.perSessionLimit ?? Number.POSITIVE_INFINITY;
  const hitsPerFile = new Map<number, number>();
  const filesWithMore = new Set<number>();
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
      const candidate = toCandidate(next.value);
      const file = files.get(candidate.fileId);
      if (file === undefined) {
        continue;
      }
      // A file at its cap is not read again; its later candidates only mark that it had more.
      if ((hitsPerFile.get(candidate.fileId) ?? 0) >= perSessionLimit) {
        filesWithMore.add(candidate.fileId);
        continue;
      }
      if (!openFiles.has(candidate.fileId)) {
        openFiles.set(candidate.fileId, openIntactFile(file));
      }
      const fd = openFiles.get(candidate.fileId);
      if (fd === undefined) {
        continue;
      }
      verifiedLines += 1;
      const item = readItemsAt(fd, candidate)?.find(
        (each) => each.part === candidate.part && each.entryId === candidate.entryId,
      );
      if (item === undefined || !matchesItem(item, query, request.roleFilter, patterns)) {
        continue;
      }
      hits.push(toHit(database, candidate.fileId, file, item, patterns));
      hitsPerFile.set(candidate.fileId, (hitsPerFile.get(candidate.fileId) ?? 0) + 1);
    }
  } finally {
    candidates.return?.();
    for (const fd of openFiles.values()) {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  }
  const sessionsWithMore = [...filesWithMore].flatMap((fileId) => {
    const file = files.get(fileId);
    return file === undefined ? [] : [file.path];
  });
  return { hits, truncated, sessionsWithMore, stopped };
}

/** Opens a session file if it still holds the bytes the snapshot indexed. */
function openIntactFile(file: FileInfo): number | undefined {
  let fd: number;
  try {
    fd = openSync(file.path, "r");
  } catch {
    return undefined;
  }
  let intact = false;
  try {
    intact = indexedBytesIntact(file, fstatSync(fd, { bigint: true }), fd, true);
  } catch {
    intact = false;
  }
  if (!intact) {
    closeSync(fd);
    return undefined;
  }
  return fd;
}

const FILE_COLUMNS = `file_id, path, identity, file_size, modified_ns, epoch, indexed_bytes,
  checkpoint, session_id, cwd, session_name, last_entry_id`;

function toFileInfo(row: Record<string, SQLOutputValue>): FileInfo {
  return {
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
  };
}

function loadFiles(database: SearchDatabase): Map<number, FileInfo> {
  const files = new Map<number, FileInfo>();
  const rows = database.statement(`SELECT ${FILE_COLUMNS} FROM session_files`).all();
  for (const row of rows) {
    files.set(integer(row.file_id), toFileInfo(row));
  }
  return files;
}

/** Which indexed item to read back in full. */
export interface IndexedItemRequest {
  sessionFile: string;
  entryId: string;
  part: number;
}

/**
 * The full text of one indexed item, read back from its session file at the
 * stored offset. Undefined when the index does not know the item, or the file
 * no longer holds the indexed bytes or the item, so the text is never stale.
 * Call it inside a read transaction.
 */
export function readIndexedItemText(
  database: SearchDatabase,
  request: IndexedItemRequest,
): string | undefined {
  const fileRow = database
    .statement(`SELECT ${FILE_COLUMNS} FROM session_files WHERE path = ?`)
    .get(request.sessionFile);
  if (fileRow === undefined) {
    return undefined;
  }
  const fileId = integer(fileRow.file_id);
  const itemRow = database
    .statement(
      `SELECT file_id, entry_id, part, line_offset, line_length FROM items
       WHERE file_id = ? AND entry_id = ? AND part = ?`,
    )
    .get(fileId, request.entryId, request.part);
  if (itemRow === undefined) {
    return undefined;
  }
  const fd = openIntactFile(toFileInfo(fileRow));
  if (fd === undefined) {
    return undefined;
  }
  try {
    const candidate = toCandidate(itemRow);
    return readItemsAt(fd, candidate)?.find(
      (each) => each.part === candidate.part && each.entryId === candidate.entryId,
    )?.text;
  } finally {
    closeSync(fd);
  }
}

/** The conditions candidateRows() turns into SQL. */
interface CandidateFilter {
  /** FTS5 expression from buildMatchExpression(). Undefined matches every item. */
  matchExpression: string | undefined;
  kinds: readonly ItemKind[];
  toolName: string | undefined;
  /** Files allowed by cwd: and name:. Undefined allows every file. */
  fileIds: number[] | undefined;
  /** Files left out, such as the session open in pi. */
  excludedFileIds: readonly number[];
  timeRange: TimeRange;
}

/**
 * Streams candidate rows, newest first, so a search that fills its limit
 * early never reads the rest. Kind, tool, file, and time filters run in SQL.
 */
function candidateRows(
  database: SearchDatabase,
  filter: CandidateFilter,
): Iterator<Record<string, SQLOutputValue>> {
  const { matchExpression, kinds, toolName, fileIds, excludedFileIds, timeRange } = filter;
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
  for (const fileId of excludedFileIds) {
    conditions.push("file_id != ?");
    parameters.push(fileId);
  }
  // created_at holds the same timestamp as SearchableItem, so this matches inTimeRange().
  if (timeRange.since !== undefined) {
    conditions.push("created_at >= ?");
    parameters.push(timeRange.since);
  }
  if (timeRange.until !== undefined) {
    conditions.push("created_at < ?");
    parameters.push(timeRange.until);
  }
  const sql = `SELECT file_id, entry_id, part, line_offset, line_length FROM items
    WHERE ${conditions.join(" AND ")}
    ORDER BY created_at DESC, item_id DESC`;
  return database.statement(sql).iterate(...parameters);
}

function toCandidate(row: Record<string, SQLOutputValue>): Candidate {
  return {
    fileId: integer(row.file_id),
    entryId: text(row.entry_id),
    part: integer(row.part),
    lineOffset: integer(row.line_offset),
    lineLength: integer(row.line_length),
  };
}

/**
 * Reads a candidate's line back and extracts its items. Undefined when the
 * line cannot be read or parsed, as when the file is mid-write.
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

/**
 * Entry ids on the branch pi opens for a file: the path from the last entry
 * in the file up to the root, because pi sets the leaf to the last entry.
 */
function activeBranch(database: SearchDatabase, fileId: number, file: FileInfo): Set<string> {
  // Within one epoch a file only grows, so the indexed length identifies its entries.
  const key = `${fileId}:${file.epoch}:${file.indexedBytes}`;
  const cached = database.activeBranches.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const parents = new Map<string, string | null>();
  const rows = database
    .statement("SELECT entry_id, parent_id FROM entry_parents WHERE file_id = ?")
    .all(fileId);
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
  if (database.activeBranches.size > ACTIVE_BRANCH_CACHE_ENTRIES) {
    database.activeBranches.clear();
  }
  database.activeBranches.set(key, branch);
  return branch;
}

function toHit(
  database: SearchDatabase,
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
    onActiveBranch: activeBranch(database, fileId, file).has(item.entryId),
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
