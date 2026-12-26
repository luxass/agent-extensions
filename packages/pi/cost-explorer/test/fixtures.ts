import type { SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import { analyze, type Analysis } from "../src/analysis.ts";
import { CostDialog } from "../src/dialog.ts";

type Usage = Extract<SessionEntry, { type: "usage" }>["usage"];

/** Key sequences the dialog reads with Pi's default keybindings. */
export const KEYS = {
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  pageUp: "\u001b[5~",
  pageDown: "\u001b[6~",
  home: "\u001b[H",
  end: "\u001b[F",
  tab: "\t",
  enter: "\r",
  escape: "\u001b",
};

/** Costs in dollars per token, so totals look like real model prices. */
const PRICES = {
  "claude-opus": { input: 15e-6, output: 75e-6, cacheRead: 1.5e-6, cacheWrite: 18.75e-6 },
  "gpt-mini": { input: 0.4e-6, output: 1.6e-6, cacheRead: 0.1e-6, cacheWrite: 0 },
  "local-model": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
} as const;
type ModelName = keyof typeof PRICES;

function usage(model: ModelName, seed: number): Usage {
  const price = PRICES[model];
  const input = 200 + ((seed * 37) % 900);
  const output = 50 + ((seed * 53) % 2400);
  const cacheRead = (seed * 7919) % 60_000;
  const cacheWrite = seed % 3 === 0 ? 1500 + ((seed * 11) % 4000) : 0;
  const cost = {
    input: input * price.input,
    output: output * price.output,
    cacheRead: cacheRead * price.cacheRead,
    cacheWrite: cacheWrite * price.cacheWrite,
    total: 0,
  };
  cost.total = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    reasoning: seed % 4 === 0 ? 120 : undefined,
    cost,
  };
}

interface SampleSession {
  entries: SessionEntry[];
  /** Ids on the current branch. The sample has one abandoned branch. */
  branchIds: Set<string>;
}

/**
 * Builds a deterministic session with `prompts` prompts of `requestsPerPrompt` model requests
 * each. It covers every usage source, failed requests, an unpriced model, long prompts, and
 * one prompt on another branch.
 */
export function sampleSession(prompts = 12, requestsPerPrompt = 3): SampleSession {
  const entries: SessionEntry[] = [];
  const offBranch = new Set<string>();
  const start = Date.UTC(2026, 11, 1, 9, 0, 0);
  let parentId: string | null = null;
  let count = 0;

  const add = (entry: Record<string, unknown>, onBranch = true): string => {
    count += 1;
    const id = `e${count}`;
    const timestamp = new Date(start + count * 41_000).toISOString();
    entries.push({ ...entry, id, parentId, timestamp } as unknown as SessionEntry);
    if (!onBranch) offBranch.add(id);
    parentId = id;
    return id;
  };

  for (let prompt = 1; prompt <= prompts; prompt += 1) {
    const forkPoint: string | null = parentId;
    // The second prompt was abandoned: the session continues from before it.
    const onBranch = prompt !== 2;
    const text =
      prompt % 5 === 0
        ? `Prompt ${prompt}: ${"rewrite the session index so that it handles very long transcripts ".repeat(12)}`
        : `Prompt ${prompt}: fix the failing test in module ${prompt}`;
    add({ type: "message", message: { role: "user", content: text, timestamp: 0 } }, onBranch);

    for (let request = 1; request <= requestsPerPrompt; request += 1) {
      const seed = prompt * 31 + request;
      const model: ModelName =
        prompt % 7 === 3 ? "local-model" : request % 2 === 0 ? "gpt-mini" : "claude-opus";
      const tools =
        request === requestsPerPrompt ? [] : seed % 2 === 0 ? ["bash"] : ["read", "edit"];
      const stopReason =
        seed % 17 === 0 ? "error" : seed % 19 === 0 ? "aborted" : tools.length ? "toolUse" : "stop";
      add(
        {
          type: "message",
          message: {
            role: "assistant",
            api: "anthropic-messages",
            provider:
              model === "gpt-mini" ? "openai" : model === "local-model" ? "ollama" : "anthropic",
            model,
            content: [
              { type: "text", text: "Working on it." },
              ...tools.map((name, index) => ({
                type: "toolCall",
                id: `call-${seed}-${index}`,
                name,
                arguments: {},
              })),
            ],
            usage: usage(model, seed),
            stopReason,
            timestamp: 0,
          },
        },
        onBranch,
      );
      for (const name of tools) {
        add(
          {
            type: "message",
            message: {
              role: "toolResult",
              toolCallId: `call-${seed}`,
              toolName: name,
              content: [{ type: "text", text: "done" }],
              isError: seed % 5 === 0,
              durationMs: 300 + seed * 10,
              // The edit tool reports a nested model call now and then.
              usage: name === "edit" && seed % 3 === 0 ? usage("gpt-mini", seed + 1) : undefined,
              timestamp: 0,
            },
          },
          onBranch,
        );
      }
    }

    if (prompt % 4 === 0) {
      add(
        {
          type: "usage",
          kind: "pi-subagents",
          note: `review ${prompt}`,
          provider: "anthropic",
          model: "claude-opus",
          usage: usage("claude-opus", prompt * 101),
        },
        onBranch,
      );
      add(
        {
          type: "custom",
          customType: "subagents-usage",
          data: {
            name: `scout ${prompt}`,
            provider: "openai",
            model: "gpt-mini",
            usage: usage("gpt-mini", prompt * 103),
          },
        },
        onBranch,
      );
      add({
        type: "usage",
        kind: "title",
        provider: "openai",
        model: "gpt-mini",
        usage: usage("gpt-mini", prompt * 107),
      });
    }
    if (prompt === 6) {
      add({
        type: "compaction",
        summary: "Summary",
        firstKeptEntryId: "e1",
        tokensBefore: 90_000,
        usage: usage("claude-opus", 600),
      });
    }
    if (prompt === 2) parentId = forkPoint;
  }

  const branchIds = new Set(entries.map((entry) => entry.id).filter((id) => !offBranch.has(id)));
  return { entries, branchIds };
}

interface DialogSetup {
  /** Session to analyze. Defaults to `sampleSession()`. */
  session?: SampleSession;
  /** Analysis to show instead of analyzing a session. A function is called on every load. */
  analysis?: Analysis | (() => Analysis);
  theme?: Theme;
  /** Terminal rows. */
  rows?: number;
}

/** Opens a dialog on a small fake of Pi's TUI, the way `/cost` does. */
export function openDialog(setup: DialogSetup = {}) {
  const session = setup.session ?? sampleSession();
  let loads = 0;
  let closed = false;
  const load = (onlyCurrentBranch: boolean): Analysis => {
    loads += 1;
    if (typeof setup.analysis === "function") return setup.analysis();
    if (setup.analysis) return setup.analysis;
    const branch = session.entries.filter((entry) => session.branchIds.has(entry.id));
    return analyze(onlyCurrentBranch ? branch : session.entries, session.branchIds);
  };
  const dialog = new CostDialog({
    tui: { terminal: { rows: setup.rows ?? 40 }, requestRender() {} } as never,
    theme: setup.theme ?? countingTheme().theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    load,
    done: () => {
      closed = true;
    },
  });
  return { dialog, loads: () => loads, closed: () => closed };
}
