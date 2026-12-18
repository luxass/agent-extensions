import type { CompactionResult, SessionEntry } from "@earendil-works/pi-coding-agent";

type CacheUsage = Pick<
  NonNullable<CompactionResult["usage"]>,
  "input" | "cacheRead" | "cacheWrite"
>;

export function cacheReadout(usage?: CacheUsage) {
  if (!usage) return "unknown";
  const { input, cacheRead, cacheWrite } = usage;
  const total = input + cacheRead + cacheWrite;
  if (!Number.isFinite(total) || total <= 0) return "unknown";
  return `${cacheRead}/${total} (${Math.round((100 * cacheRead) / total)}%)`;
}

// Only report existing usage. No additional requests or changes to cache routing.
export function cacheReport(branch: SessionEntry[], pendingUsage?: CacheUsage) {
  const rows: string[] = [];
  let after = false;
  for (const entry of branch) {
    if (entry.type === "compaction") {
      rows.push(`Summary applied · ${cacheReadout(entry.usage)}`);
      after = true;
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      if (["error", "aborted"].includes(entry.message.stopReason)) continue;
      rows.push(
        `Main${after ? " (first after apply)" : ""} · ${cacheReadout(entry.message.usage)}`,
      );
      after = false;
    } else if (entry.type === "usage") {
      const label = entry.kind === "pi-subagents" ? `Subagent ${entry.note ?? ""}` : entry.kind;
      rows.push(`${label} · ${cacheReadout(entry.usage)}`);
    }
  }
  if (pendingUsage) rows.push(`Summary held · ${cacheReadout(pendingUsage)}`);
  if (!rows.length) return "No recorded requests yet.";
  return ["Cache reads / input tokens · latest 12, oldest first", ...rows.slice(-12)].join("\n");
}
