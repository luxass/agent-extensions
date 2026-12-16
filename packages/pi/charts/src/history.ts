import { serialize } from "node:v8";

const maxCharts = 10;
const maxBytes = 8 * 1024 * 1024;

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
