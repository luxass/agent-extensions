import type { SessionEntry } from "@earendil-works/pi-coding-agent";

interface TraceRequest {
  kind: "request";
  id: string;
  timestamp: string;
  number: number;
  model: string;
  stopReason: string;
  hasToolCalls: boolean;
  prompt: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reuse: number | null;
  output: number | null;
  cost: number | null;
}

interface Compaction {
  kind: "compaction";
  id: string;
  timestamp: string;
  after: number;
  tokensBefore: number;
}

/** A saved branch event, without message content or summary text. */
export type TraceEvent = TraceRequest | Compaction;

function measurement(value: number) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Read getBranch() once, in parent order. Only assistant replies advance the request axis. */
export function readTrace(branch: readonly SessionEntry[]) {
  const events: TraceEvent[] = [];
  const requests: TraceRequest[] = [];
  const boundaries: number[] = [];
  let peak: { number: number; cost: number } | undefined;

  for (const entry of branch) {
    const { id, timestamp } = entry;
    if (entry.type === "compaction") {
      const after = requests.length;
      if (boundaries.at(-1) !== after) boundaries.push(after);
      events.push({ kind: "compaction", id, timestamp, after, tokensBefore: entry.tokensBefore });
      continue;
    }
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;

    const { provider, model, stopReason, usage } = entry.message;
    const input = measurement(usage?.input);
    const cacheRead = measurement(usage?.cacheRead);
    const cacheWrite = measurement(usage?.cacheWrite);
    const output = measurement(usage?.output);
    const cost = measurement(usage?.cost?.total);
    const prompt =
      input !== null && cacheRead !== null && cacheWrite !== null
        ? input + cacheRead + cacheWrite
        : null;
    // Failed attempts can have an empty usage record. Leave gaps instead of showing a cache miss.
    const reported = Boolean(prompt || output || cost);
    const request: TraceRequest = {
      kind: "request",
      id,
      timestamp,
      number: requests.length + 1,
      model: `${provider}/${model}`,
      stopReason,
      hasToolCalls: entry.message.content.some((block) => block.type === "toolCall"),
      prompt: prompt || null,
      cacheRead: reported ? cacheRead : null,
      cacheWrite: reported ? cacheWrite : null,
      reuse: prompt && cacheRead !== null ? cacheRead / prompt : null,
      output: reported ? output : null,
      cost: reported ? cost : null,
    };
    if (request.cost !== null && (!peak || request.cost > peak.cost)) {
      peak = { number: request.number, cost: request.cost };
    }
    requests.push(request);
    events.push(request);
  }
  return { requests, events, boundaries, peak, leafId: branch.at(-1)?.id };
}

/** Snapshot shared by the dashboard, text fallback and event picker. */
export type Trace = ReturnType<typeof readTrace>;

const MAX_SAMPLES = 240;

// Reserve two slots per visible compaction. Each group adds at most six actual requests:
// both ends, peak prompt, cost and output, and lowest cache reuse.
function chartRequests(requests: TraceRequest[], boundaries: number[]) {
  if (requests.length <= MAX_SAMPLES) return requests;
  const neighbors = new Set(boundaries.flatMap((after) => [after, after + 1]));
  const groups = Math.floor((MAX_SAMPLES - neighbors.size) / 6);
  const size = Math.ceil(requests.length / groups);
  const samples: TraceRequest[] = [];
  for (let i = 0; i < requests.length; i += size) {
    const group = requests.slice(i, i + size);
    const keep = new Set([group[0], group.at(-1)]);
    for (const key of ["prompt", "cost", "output", "reuse"] as const) {
      keep.add(
        group.reduce((best, candidate) => {
          const a = best[key];
          const b = candidate[key];
          if (b === null) return best;
          if (a === null || (key === "reuse" ? b < a : b > a)) return candidate;
          return best;
        }),
      );
    }
    for (const request of group) {
      if (keep.has(request) || neighbors.has(request.number)) samples.push(request);
    }
  }
  return samples;
}

/** Build a content-free Pi Charts dashboard, or return undefined without measurements. */
export function buildTraceSpec({ requests, events, boundaries, peak }: Trace) {
  const visible = boundaries.slice(-12);
  const samples = chartRequests(requests, visible);
  const x = samples.map((r) => r.number);
  const rules = visible.map((after) => ({
    type: "rule" as const,
    x: after + 0.5,
    style: "dashed",
    color: "orange",
  }));
  const panels = [
    ["prompt", "Prompt tokens including cache", "compact", "blue"],
    ["reuse", "Cache reads / prompt", "percent", "teal"],
    ["cost", "Reported request cost", "currency", "red"],
    ["output", "Output tokens", "compact", "purple"],
  ] as const;
  const observed = panels.filter(([key]) => samples.some((r) => r[key] !== null));
  if (!observed.length) return undefined;

  const notes = ["Assistant request number"];
  if (samples.length < requests.length) notes.push("sampled");
  if (rules.length) {
    const which = boundaries.length > rules.length ? `last ${rules.length} ` : "";
    notes.push(`dashed: ${which}compaction boundaries`);
  }
  notes.push(peak ? `/trace events ${peak.number} for peak cost` : "/trace events");
  return {
    title: "Session trace · active branch",
    subtitle: notes.join(" · "),
    columns: 2,
    metrics: [
      { label: "Requests", value: requests.length, format: "integer" },
      { label: "Compactions", value: events.length - requests.length, format: "integer" },
      ...(peak
        ? [
            {
              label: `Peak cost · #${peak.number}`,
              value: Number(peak.cost.toPrecision(6)),
              format: "currency",
            },
          ]
        : []),
    ],
    panels: observed.map(([key, title, format, color]) => ({
      title,
      x,
      xAxis: { format: "integer" },
      yAxis: { format },
      marks: [{ type: "line" as const, color, y: samples.map((r) => r[key]) }, ...rules],
    })),
  };
}
