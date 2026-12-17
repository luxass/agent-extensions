import { stripVTControlCharacters } from "node:util";
import { deserialize, serialize } from "node:v8";

import { parseChart } from "./spec.ts";

const maxCharts = 10;
const maxBytes = 8 * 1024 * 1024;

/**
 * The number makes duplicate titles distinct in Pi's select dialog.
 */
export function chartListLabel(snapshot: Buffer, index: number) {
  const chart = parseChart(deserialize(snapshot));
  const title = stripVTControlCharacters(chart.title ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim();
  const fallback =
    "panels" in chart
      ? `Dashboard · ${chart.panels.length} ${chart.panels.length === 1 ? "panel" : "panels"}`
      : `Untitled ${chart.marks[0]!.type} chart`;
  return `${index + 1}  ${title || fallback}`;
}

/**
 * Snapshot only the specification. Keeping serialized bytes gives the history
 * a size limit even when individual charts contain large source arrays.
 */
export function rememberChart(history: Buffer[], input: unknown) {
  const snapshot = serialize(input);
  if (snapshot.byteLength > maxBytes) return false;

  history.unshift(snapshot);
  let bytes = 0;
  for (const [index, chart] of history.entries()) {
    bytes += chart.byteLength;
    if (index >= maxCharts || bytes > maxBytes) {
      history.length = index;
      break;
    }
  }
  return true;
}
