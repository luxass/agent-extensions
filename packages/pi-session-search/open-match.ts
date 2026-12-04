/**
 * What Enter does in the picker: switch session and branch when needed, with
 * confirmation, through pi's public command APIs, then bring the message into
 * view when pi allows it.
 */

import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { cleanForDisplay, kindLabel } from "./display-text.ts";
import type { SearchHit } from "./hits.ts";
import { firstMatchIndex, parseQuery, termPatterns } from "./query.ts";
import { extractSearchableItems } from "./searchable-text.ts";
import { countOccurrences, normalizeForComparison, type RevealTarget, revealInTranscript } from "./transcript-scroll.ts";

/** Longest text used to find a message in the rendered transcript. */
const NEEDLE_CHARS = 48;

interface EntryLink {
  id: string;
  parentId: string | null;
}

function asEntryLink(entry: unknown): EntryLink | undefined {
  if (typeof entry !== "object" || entry === null) {
    return undefined;
  }
  const record = entry as Record<string, unknown>;
  if (typeof record.id !== "string") {
    return undefined;
  }
  return { id: record.id, parentId: typeof record.parentId === "string" ? record.parentId : null };
}

/**
 * The leaf of the most recently active branch below an entry. At each step it
 * follows the child whose subtree holds the latest-written entry. Navigating
 * there opens the branch that holds the entry, as it was last used.
 */
export function branchTipOf(entries: readonly unknown[], entryId: string): string {
  const links: EntryLink[] = [];
  for (const entry of entries) {
    const link = asEntryLink(entry);
    if (link !== undefined) {
      links.push(link);
    }
  }
  // Entries are append-only, so a child is always written after its parent.
  // Walking backwards gives every subtree its latest write position.
  const latestInSubtree = new Map<string, number>();
  for (let position = links.length - 1; position >= 0; position -= 1) {
    const link = links[position] as EntryLink;
    const latest = Math.max(latestInSubtree.get(link.id) ?? position, position);
    latestInSubtree.set(link.id, latest);
    if (link.parentId !== null) {
      latestInSubtree.set(link.parentId, Math.max(latestInSubtree.get(link.parentId) ?? -1, latest));
    }
  }
  const children = new Map<string, string[]>();
  for (const link of links) {
    if (link.parentId !== null) {
      const siblings = children.get(link.parentId) ?? [];
      siblings.push(link.id);
      children.set(link.parentId, siblings);
    }
  }

  let tip = entryId;
  const seen = new Set<string>([tip]);
  for (;;) {
    let next: string | undefined;
    let nextLatest = -1;
    for (const child of children.get(tip) ?? []) {
      const latest = latestInSubtree.get(child) ?? -1;
      if (latest > nextLatest) {
        next = child;
        nextLatest = latest;
      }
    }
    if (next === undefined || seen.has(next)) {
      return tip;
    }
    seen.add(next);
    tip = next;
  }
}

/** First line of text, cut to a length that rarely wraps in the transcript. */
function leadingText(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
  return cutAtWord(firstLine.trim(), NEEDLE_CHARS);
}

function cutAtWord(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const space = text.lastIndexOf(" ", limit);
  return text.slice(0, space > limit / 2 ? space : limit);
}

/**
 * Texts that identify the message in the rendered transcript, best first:
 * the words at the match, then the start of the message.
 */
export function transcriptNeedles(hit: SearchHit, queryText: string): string[] {
  const cleaned = cleanForDisplay(hit.text);
  const needles: string[] = [];
  const patterns = termPatterns(parseQuery(queryText));
  if (patterns.length > 0 && !hit.fuzzy) {
    const at = firstMatchIndex(cleaned, patterns);
    const lineEnd = cleaned.indexOf("\n", at);
    const rest = cleaned.slice(at, lineEnd < 0 ? undefined : lineEnd);
    needles.push(cutAtWord(rest.trim(), NEEDLE_CHARS));
  }
  if (hit.kind === "toolCall") {
    // Tool calls render their primary argument, not the tool name we prefix.
    const firstLine = cleaned.split("\n")[0] ?? "";
    const space = firstLine.indexOf(" ");
    if (space > 0) {
      needles.push(cutAtWord(firstLine.slice(space + 1).trim(), NEEDLE_CHARS));
    }
  }
  if (!hit.clippedStart) {
    needles.push(leadingText(cleaned));
  }
  return [...new Set(needles.filter((needle) => normalizeForComparison(needle).length >= 3))];
}

/**
 * Builds the reveal target: which occurrence of the first needle belongs to the
 * hit, counted over the messages pi renders before it.
 */
function revealTarget(sessionManager: ExtensionContext["sessionManager"], hit: SearchHit, queryText: string): RevealTarget | undefined {
  const contextEntries = sessionManager.buildContextEntries();
  const position = contextEntries.findIndex((entry) => entry.id === hit.entryId);
  if (position < 0) {
    return undefined;
  }
  const needles = transcriptNeedles(hit, queryText);
  const first = needles[0];
  let occurrence = 0;
  if (first !== undefined) {
    const needle = normalizeForComparison(first);
    for (const entry of contextEntries.slice(0, position)) {
      for (const item of extractSearchableItems(entry)) {
        occurrence += countOccurrences(normalizeForComparison(item.text), needle);
      }
    }
  }
  return { needles, occurrence };
}

/** Context methods used after a session switch; the replacement context provides them too. */
type OpeningContext = Pick<ExtensionCommandContext, "ui" | "sessionManager" | "navigateTree" | "isIdle">;

async function revealAndReport(ctx: OpeningContext, tui: TUI | undefined, hit: SearchHit, queryText: string, afterSwitch: boolean): Promise<void> {
  const target = revealTarget(ctx.sessionManager, hit, queryText);
  if (target === undefined) {
    ctx.ui.notify("That message is folded into a compaction summary, so it is not in the transcript.", "info");
    return;
  }
  const outcome = await revealInTranscript(tui, target, afterSwitch);
  if (outcome === "unsupported") {
    ctx.ui.notify("Scroll up to find the message. Jumping to it needs fullscreen mode (tuiMode).", "info");
  } else if (outcome === "not-found") {
    ctx.ui.notify("Could not find the message on screen. It may be inside collapsed tool output.", "info");
  }
}

/** Moves to the branch that holds the hit, after asking. Returns false when the user declines or pi is busy. */
async function switchBranch(ctx: OpeningContext, hit: SearchHit): Promise<boolean> {
  const confirmed = await ctx.ui.confirm(
    "Switch branch?",
    `This ${kindLabel(hit)} message is on another branch of the session. Switch to that branch? No branch summary is created.`,
  );
  if (!confirmed) {
    return false;
  }
  if (!ctx.isIdle()) {
    ctx.ui.notify("Wait for pi to finish, then open the match again.", "warning");
    return false;
  }
  const tip = branchTipOf(ctx.sessionManager.getEntries(), hit.entryId);
  try {
    const result = await ctx.navigateTree(tip, { summarize: false });
    return !result.cancelled;
  } catch (error) {
    ctx.ui.notify(`Could not switch branch: ${error instanceof Error ? error.message : String(error)}`, "error");
    return false;
  }
}

/** Notifies through a context that may be stale after a session switch. */
function notifySafely(ctx: Pick<ExtensionCommandContext, "ui">, message: string, type: "info" | "warning" | "error"): void {
  try {
    ctx.ui.notify(message, type);
  } catch {
    // The old session's context is gone; there is nowhere left to report.
  }
}

/** Handles Enter on a hit. Never throws: problems become notifications. */
export async function openHit(ctx: ExtensionCommandContext, tui: TUI | undefined, hit: SearchHit, queryText: string): Promise<void> {
  const currentFile = ctx.sessionManager.getSessionFile();
  const inCurrentSession = hit.sessionFile === undefined || hit.sessionFile === currentFile;

  if (inCurrentSession) {
    if (ctx.sessionManager.getEntry(hit.entryId) === undefined) {
      ctx.ui.notify("That message is no longer in this session.", "warning");
      return;
    }
    const onBranch = ctx.sessionManager.getBranch().some((entry) => entry.id === hit.entryId);
    if (!onBranch) {
      if (!(await switchBranch(ctx, hit))) {
        return;
      }
    }
    await revealAndReport(ctx, tui, hit, queryText, !onBranch);
    return;
  }

  const sessionFile = hit.sessionFile;
  if (sessionFile === undefined) {
    return;
  }
  const where = hit.sessionName ?? hit.cwd;
  const confirmed = await ctx.ui.confirm("Open another session?", `The match is in another session (${where}). Switch to it?`);
  if (!confirmed) {
    return;
  }
  if (!ctx.isIdle()) {
    ctx.ui.notify("Wait for pi to finish, then open the match again.", "warning");
    return;
  }
  try {
    const result = await ctx.switchSession(sessionFile, {
      // Runs with the replacement session's context. Only plain data is captured.
      withSession: async (next) => {
        if (next.sessionManager.getEntry(hit.entryId) === undefined) {
          next.ui.notify("The message was not found in that session.", "warning");
          return;
        }
        const onBranch = next.sessionManager.getBranch().some((entry) => entry.id === hit.entryId);
        if (!onBranch && !(await switchBranch(next, hit))) {
          return;
        }
        await revealAndReport(next, tui, hit, queryText, true);
      },
    });
    if (result.cancelled) {
      notifySafely(ctx, "Session switch was cancelled.", "info");
    }
  } catch (error) {
    notifySafely(ctx, `Could not open that session: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}
