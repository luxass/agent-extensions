import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

type Session = Pick<
  ExtensionContext["sessionManager"],
  "getBranch" | "getEntries" | "getSessionId"
>;

const active = new Set(["queued", "running", "stopping"]);
const finished = new Set(["completed", "stopped", "failed", "interrupted"]);
const header =
  "\n\n<subagents>\nLast recorded status by task name and run (check with get_subagent_result):\n";
const footer = "\n</subagents>";

function subagentRecord(entry: SessionEntry, sessionId: string) {
  if (entry.type !== "custom" || entry.customType !== "subagents-record") return undefined;
  const data = entry.data as Record<string, unknown> | undefined;
  if (data?.sessionId !== sessionId || typeof data.id !== "string" || !data.id) return undefined;
  return { id: data.id, name: data.name, run: data.run, status: data.status };
}

// Idle compaction must account for work on other branches of this session too.
export function hasActiveSubagents(session: Session): boolean {
  const sessionId = session.getSessionId();
  const running = new Set<string>();
  for (const entry of session.getEntries()) {
    const record = subagentRecord(entry, sessionId);
    if (!record || typeof record.status !== "string") continue;
    if (active.has(record.status)) running.add(record.id);
    else running.delete(record.id);
  }
  return running.size > 0;
}

/**
 * Call after the final checkpoint validation. Only queued records prove a run started
 * on this branch. Its later updates can land on another branch while the user navigates.
 */
export function withSubagentSnapshot(
  summary: string,
  session: Session,
  branch = session.getBranch(),
): string {
  const start = summary.lastIndexOf(header);
  const base = start >= 0 && summary.endsWith(footer) ? summary.slice(0, start) : summary;
  const sessionId = session.getSessionId();
  const launches = new Map<string, { name: string; run: number }>();
  for (const entry of branch) {
    const record = subagentRecord(entry, sessionId);
    if (record?.status !== "queued") continue;
    const { id, name, run } = record;
    if (
      typeof name === "string" &&
      name.length <= 64 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) &&
      typeof run === "number" &&
      Number.isSafeInteger(run) &&
      run > 0
    )
      launches.set(id, { name, run });
  }
  if (!launches.size) return base;

  const working: string[] = [];
  const recent: string[] = [];
  const entries = session.getEntries();
  for (
    let index = entries.length - 1;
    index >= 0 && launches.size && working.length < 20;
    index--
  ) {
    const entry = entries[index];
    if (!entry) continue;
    const record = subagentRecord(entry, sessionId);
    if (!record) continue;
    const launch = launches.get(record.id);
    if (!launch) continue;
    // Never fall back to a stale run if the agent resumed elsewhere.
    launches.delete(record.id);
    const { name, run, status } = record;
    if (name !== launch.name || run !== launch.run || typeof status !== "string") continue;
    if (!active.has(status) && !finished.has(status)) continue;
    const line = `- ${launch.name} (run ${launch.run}): ${status}`;
    if (active.has(status)) working.push(line);
    else if (recent.length < 10) recent.push(line);
  }
  const lines = [...working, ...recent].slice(0, 20);
  return lines.length ? base + header + lines.join("\n") + footer : base;
}
