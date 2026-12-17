import { hash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";

import {
  getAgentDir,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { visitSessionFile } from "./session-file.ts";
import {
  addUsage,
  createUsageTotals,
  isPriced,
  SOURCE_LABELS,
  usageRecordForEntry,
  type Usage,
  type UsageRecord,
  type UsageTotals,
} from "./usage.ts";

/** Daily totals are in local calendar order, including days with no usage. */
export interface Insights {
  projectOnly: boolean;
  daily: Map<string, UsageTotals>;
  total: UsageTotals;
  projects: Map<string, number>;
  models: Map<string, number>;
  modelLabels: Map<string, string>;
  sources: Map<string, number>;
  unpriced: number;
  skipped: number;
}

interface Origin {
  cwd: string;
  created: number;
}

function sessionOrigin(cwd: string, timestamp?: string): Origin {
  const created = Date.parse(timestamp ?? "");
  return { cwd: resolve(cwd), created: Number.isFinite(created) ? created : Infinity };
}

function localDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function validUsage(usage: Usage) {
  if (!Number.isFinite(usage?.cost?.total) || usage.cost.total < 0) return false;
  for (const kind of ["input", "output", "cacheRead", "cacheWrite"] as const) {
    if (!Number.isSafeInteger(usage[kind]) || usage[kind] < 0) return false;
    if (!Number.isFinite(usage.cost[kind]) || usage.cost[kind] < 0) return false;
  }
  return true;
}

// A fork can change parent IDs and the session ID. Entry IDs alone are short and session-local.
function fingerprint(record: UsageRecord) {
  const { entryId, source, timestamp, provider, model, usage } = record;
  return hash(
    "sha256",
    JSON.stringify([
      entryId,
      source,
      timestamp,
      provider,
      model,
      usage.input,
      usage.output,
      usage.cacheRead,
      usage.cacheWrite,
      usage.cost.total,
    ]),
    "base64",
  );
}

function addSpend(group: Map<string, number>, key: string, cost: number) {
  group.set(key, (group.get(key) ?? 0) + cost);
}

/** Read all branches through now. Only in-range fingerprints and aggregates survive each file. */
export async function collectInsights(
  ctx: Pick<ExtensionContext, "cwd" | "sessionManager">,
  days: 7 | 30,
  projectOnly: boolean,
  now = new Date(),
  signal?: AbortSignal,
): Promise<Insights> {
  signal?.throwIfAborted();
  const daily = new Map<string, UsageTotals>();
  // Subtract calendar days, not 24-hour periods, across daylight saving changes.
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    daily.set(localDay(date), createUsageTotals());
  }
  const report: Insights = {
    projectOnly,
    daily,
    total: createUsageTotals(),
    projects: new Map(),
    models: new Map(),
    modelLabels: new Map(),
    sources: new Map(),
    unpriced: 0,
    skipped: 0,
  };
  const seen = new Map<string, { origin: Origin; cost: number }>();

  function include(entry: SessionEntry, origin: Origin) {
    let record: UsageRecord | undefined;
    try {
      record = usageRecordForEntry(entry);
    } catch {
      // A malformed message or extension entry need not hide the rest of the session.
      report.skipped++;
      return;
    }
    if (!record) return;
    const { timestamp, usage, model, provider, source } = record;
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      report.skipped++;
      return;
    }
    const day = daily.get(localDay(new Date(timestamp)));
    if (!day || timestamp > now.getTime()) return;
    if (
      typeof record.entryId !== "string" ||
      !record.entryId ||
      !validUsage(usage) ||
      (model !== undefined && typeof model !== "string") ||
      (provider !== undefined && typeof provider !== "string")
    ) {
      report.skipped++;
      return;
    }

    const key = fingerprint(record);
    const previous = seen.get(key);
    const cost = usage.cost.total;
    if (previous) {
      // A fork can arrive before its parent. Defer project attribution until the scan ends.
      if (origin.created < previous.origin.created) previous.origin = origin;
      return;
    }
    seen.set(key, { origin, cost });
    const modelKey = model ? JSON.stringify([provider, model]) : source;
    addSpend(report.models, modelKey, cost);
    report.modelLabels.set(
      modelKey,
      model
        ? `${win32.basename(provider || "unknown")}/${win32.basename(model)}`
        : SOURCE_LABELS[source],
    );
    addSpend(report.sources, SOURCE_LABELS[source], cost);
    addUsage(report.total, usage);
    addUsage(day, usage);
    if (!isPriced(usage)) report.unpriced++;
  }

  const current = ctx.sessionManager;
  const header = current.getHeader();
  const active = sessionOrigin(header?.cwd || ctx.cwd, header?.timestamp);
  const project = projectOnly ? resolve(ctx.cwd) : undefined;
  if (!project || active.cwd === project) {
    for (const entry of current.getEntries()) include(entry, active);
  }
  function selectSession(header: { cwd: string; timestamp: string }) {
    const origin = sessionOrigin(header.cwd, header.timestamp);
    if (project && origin.cwd !== project) return undefined;
    return (entry: SessionEntry) => include(entry, origin);
  }

  const file = current.getSessionFile();
  const activePath = file && resolve(file);

  const root = resolve(getAgentDir(), "sessions");
  const directories = new Set([root]);
  try {
    const custom = current.getSessionDir();
    // Discover immediate children through the root so a linked project directory stays excluded.
    if (custom && dirname(resolve(custom)) !== root) directories.add(resolve(custom));
  } catch {
    // In-memory sessions can have no directory.
    if (file) report.skipped++;
  }
  for (const directory of directories) {
    signal?.throwIfAborted();
    let items: Dirent[];
    try {
      if (!(await lstat(directory)).isDirectory()) {
        report.skipped++;
        continue;
      }
      signal?.throwIfAborted();
      items = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") report.skipped++;
      continue;
    }
    for (const item of items) {
      signal?.throwIfAborted();
      const path = join(directory, item.name);
      // Set iteration visits new directories too. Only descend one level below Pi's root.
      if (directory === root && item.isDirectory()) directories.add(path);
      if (!item.isFile() || !item.name.endsWith(".jsonl") || path === activePath) continue;
      try {
        const skipped = await visitSessionFile(path, selectSession, signal);
        report.skipped += skipped;
      } catch {
        signal?.throwIfAborted();
        report.skipped++;
      }
    }
  }
  signal?.throwIfAborted();
  for (const { origin, cost } of seen.values()) addSpend(report.projects, origin.cwd, cost);
  return report;
}
