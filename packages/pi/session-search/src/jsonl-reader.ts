/**
 * Byte-exact reading of session JSONL files.
 *
 * The index stores where each line starts and how long it is instead of the
 * text, then reads the line again when it needs to verify or preview a hit.
 * Loaded by the index worker, which strips types itself: type annotations only, and no Pi packages.
 */

import { createHash } from "node:crypto";
import { readSync } from "node:fs";

/** One complete line. `offset` and `length` are in bytes and exclude the newline. */
export interface JsonlLine {
  offset: number;
  length: number;
  text: string;
}

export interface LineBatch {
  lines: JsonlLine[];
  /** Byte offset just after the last complete line. Equal to `start` when none was read. */
  nextOffset: number;
}

const READ_CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * Reads complete lines from `start`, stopping at the first line boundary after
 * `maxBytes`. A line still being written (no newline yet) is left for later,
 * because pi appends whole lines and the rest will follow.
 */
export function readCompleteLines(fd: number, start: number, maxBytes: number): LineBatch {
  const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const pending: Buffer[] = [];
  const lines: JsonlLine[] = [];
  let position = start;
  let lineStart = start;

  for (;;) {
    const bytesRead = readSync(fd, buffer, 0, READ_CHUNK_BYTES, position);
    if (bytesRead === 0) {
      break;
    }
    let scan = 0;
    while (scan < bytesRead) {
      const newline = buffer.indexOf(NEWLINE, scan);
      if (newline === -1 || newline >= bytesRead) {
        pending.push(Buffer.from(buffer.subarray(scan, bytesRead)));
        break;
      }
      const tail = buffer.subarray(scan, newline);
      const lineBytes = pending.length > 0 ? Buffer.concat([...pending, tail]) : tail;
      pending.length = 0;
      lines.push({ offset: lineStart, length: lineBytes.length, text: lineBytes.toString("utf8") });
      lineStart += lineBytes.length + 1;
      scan = newline + 1;
      if (lineStart - start >= maxBytes) {
        return { lines, nextOffset: lineStart };
      }
    }
    position += bytesRead;
  }
  return { lines, nextOffset: lineStart };
}

function readBytesAt(fd: number, offset: number, length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const bytesRead = readSync(fd, buffer, filled, length - filled, offset + filled);
    if (bytesRead === 0) {
      break;
    }
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** Reads one line back by its byte range. */
export function readLineAt(fd: number, offset: number, length: number): string {
  return readBytesAt(fd, offset, length).toString("utf8");
}

/** Bytes hashed just before an offset to notice files rewritten in place. */
const CHECKPOINT_BYTES = 512;

/**
 * Hashes the bytes that end at `offset`. If the stored hash no longer matches,
 * the file was rewritten and its index must be rebuilt from the start.
 */
export function checkpointDigest(fd: number, offset: number): string {
  if (offset <= 0) {
    return "";
  }
  const start = Math.max(0, offset - CHECKPOINT_BYTES);
  return createHash("sha1")
    .update(readBytesAt(fd, start, offset - start))
    .digest("hex");
}
