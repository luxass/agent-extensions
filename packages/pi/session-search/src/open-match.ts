/**
 * What Enter does in the picker: switch session and branch when needed, with
 * confirmation, through pi's public command APIs, then bring the message into
 * view when pi allows it.
 */

import type {
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

import { cleanForDisplay, kindLabel } from "./display-text.ts";
import type { SearchHit } from "./hits.ts";
import { bestMatchIndex, parseQuery, termPatterns } from "./query.ts";
import { extractSearchableItems } from "./searchable-text.ts";
import {
  countOccurrences,
  expandHiddenToolOutput,
  normalizeForComparison,
  type RevealTarget,
  revealInTranscript,
  type TranscriptIdentity,
  type TranscriptNeedle,
} from "./transcript-scroll.ts";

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
      latestInSubtree.set(
        link.parentId,
        Math.max(latestInSubtree.get(link.parentId) ?? -1, latest),
      );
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

/** A needle and where it starts in the message text it was cut from. */
interface AnchoredNeedle {
  text: string;
  /** Index in the cleaned message text where this needle's own occurrence starts. */
  anchor: number;
  /** See TranscriptNeedle.pinpoints. */
  pinpoints: boolean;
}

/**
 * Needles cut from `cleaned`, best first: the words at the match, the primary
 * argument of a tool call, then the start of the message. Each keeps its
 * position so occurrences before it can be counted.
 */
function anchoredNeedles(
  cleaned: string,
  hit: Pick<SearchHit, "kind" | "fuzzy">,
  includeStart: boolean,
  queryText: string,
): AnchoredNeedle[] {
  const needles: AnchoredNeedle[] = [];
  const patterns = termPatterns(parseQuery(queryText));
  if (patterns.length > 0 && !hit.fuzzy) {
    const at = bestMatchIndex(cleaned, patterns);
    const lineEnd = cleaned.indexOf("\n", at);
    const rest = cleaned.slice(at, lineEnd < 0 ? undefined : lineEnd);
    needles.push({ text: cutAtWord(rest.trim(), NEEDLE_CHARS), anchor: at, pinpoints: true });
  }
  if (hit.kind === "toolCall") {
    // Tool calls render their primary argument, not the tool name we prefix.
    const firstLine = cleaned.split("\n")[0] ?? "";
    const space = firstLine.indexOf(" ");
    if (space > 0) {
      needles.push({
        text: cutAtWord(firstLine.slice(space + 1).trim(), NEEDLE_CHARS),
        anchor: space + 1,
        pinpoints: true,
      });
    }
  }
  if (includeStart) {
    needles.push({ text: leadingText(cleaned), anchor: 0, pinpoints: false });
  }
  const seen = new Set<string>();
  return needles.filter((needle) => {
    if (normalizeForComparison(needle.text).length < 3 || seen.has(needle.text)) {
      return false;
    }
    seen.add(needle.text);
    return true;
  });
}

/**
 * Texts that identify the message in the rendered transcript, best first:
 * the words at the match, then the start of the message.
 */
export function transcriptNeedles(hit: SearchHit, queryText: string): string[] {
  return anchoredNeedles(cleanForDisplay(hit.text), hit, !hit.clippedStart, queryText).map(
    (needle) => needle.text,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * How pi's transcript identifies the component that renders a hit: message
 * components carry the entry id, tool components carry the tool call id.
 * Shell commands have no identity in the transcript.
 */
export function transcriptIdentity(
  entry: unknown,
  hit: Pick<SearchHit, "entryId" | "kind" | "part">,
): TranscriptIdentity | undefined {
  if (!isRecord(entry) || !isRecord(entry.message)) {
    return undefined;
  }
  const message = entry.message;
  switch (hit.kind) {
    case "user":
    case "assistant":
      return { messageId: hit.entryId };
    case "toolResult":
      return typeof message.toolCallId === "string"
        ? { toolCallId: message.toolCallId }
        : undefined;
    case "toolCall": {
      // The hit's part counts the text part too; tool call items keep the order of the call blocks.
      const callIndex = extractSearchableItems(entry).filter(
        (item) => item.kind === "toolCall" && item.part < hit.part,
      ).length;
      const calls = Array.isArray(message.content)
        ? message.content.filter(
            (block): block is Record<string, unknown> =>
              isRecord(block) && block.type === "toolCall" && typeof block.name === "string",
          )
        : [];
      const id = calls[callIndex]?.id;
      return typeof id === "string" ? { toolCallId: id } : undefined;
    }
    case "shell":
      return undefined;
    default:
      return hit.kind satisfies never;
  }
}

/**
 * Builds the reveal target for a hit, given the entries pi renders on the
 * open branch. Every needle gets its own occurrence count: the times it
 * appears in earlier messages and earlier parts of the same message, plus the
 * times it appears in the hit's own text before the matched spot. The count
 * over earlier messages is made when `occurrence` is first read, because a
 * reveal that finds the message by its identity never reads it.
 * Returns undefined when the entry is not rendered, for example when a
 * compaction summary replaced it.
 */
export function buildRevealTarget(
  contextEntries: readonly unknown[],
  hit: SearchHit,
  queryText: string,
): RevealTarget | undefined {
  const position = contextEntries.findIndex((entry) => isRecord(entry) && entry.id === hit.entryId);
  if (position < 0) {
    return undefined;
  }
  const entry = contextEntries[position];
  const entryItems = extractSearchableItems(entry);
  const item = entryItems.find((candidate) => candidate.part === hit.part);
  // The full item text, so occurrences before a clipped preview window are counted too.
  const fullText = cleanForDisplay(item?.text ?? hit.text);
  const includeStart = item !== undefined || !hit.clippedStart;
  const anchored = anchoredNeedles(fullText, hit, includeStart, queryText);

  // Every earlier message, normalized. Only a reveal that cannot find the
  // message by its identity reads `occurrence`, so this waits until then.
  let earlierTexts: string[] | undefined;
  const readEarlierTexts = (): string[] => {
    if (earlierTexts === undefined) {
      earlierTexts = [];
      for (const earlier of contextEntries.slice(0, position)) {
        for (const earlierItem of extractSearchableItems(earlier)) {
          earlierTexts.push(normalizeForComparison(earlierItem.text));
        }
      }
      for (const sibling of entryItems) {
        if (sibling.part < hit.part) {
          earlierTexts.push(normalizeForComparison(sibling.text));
        }
      }
    }
    return earlierTexts;
  };

  const needles: TranscriptNeedle[] = anchored.map((needle) => {
    const normalized = normalizeForComparison(needle.text);
    const occurrenceInMessage = countOccurrences(
      normalizeForComparison(fullText.slice(0, needle.anchor)),
      normalized,
    );
    let occurrence: number | undefined;
    return {
      text: needle.text,
      get occurrence(): number {
        if (occurrence === undefined) {
          let before = 0;
          for (const text of readEarlierTexts()) {
            before += countOccurrences(text, normalized);
          }
          occurrence = before + occurrenceInMessage;
        }
        return occurrence;
      },
      occurrenceInMessage,
      pinpoints: needle.pinpoints,
    };
  });
  const identity = transcriptIdentity(entry, hit);
  return identity === undefined ? { needles } : { identity, needles };
}

function revealTarget(
  sessionManager: ExtensionContext["sessionManager"],
  hit: SearchHit,
  queryText: string,
): RevealTarget | undefined {
  return buildRevealTarget(sessionManager.buildContextEntries(), hit, queryText);
}

/** Context methods used after a session switch; the replacement context provides them too. */
type OpeningContext = Pick<
  ExtensionCommandContext,
  "ui" | "sessionManager" | "navigateTree" | "isIdle"
>;

/**
 * The UI methods a reveal uses. Tool expansion is optional because older pi
 * versions may not have it.
 */
export type RevealUi = Pick<ExtensionUIContext, "notify"> &
  Partial<Pick<ExtensionUIContext, "getToolsExpanded" | "setToolsExpanded" | "setStatus">>;

/** Footer status key for notices about a reveal. */
const REVEAL_STATUS_KEY = "session-search";
/** How long a reveal notice stays in the footer. */
export const REVEAL_STATUS_MS = 10_000;
/** Identifies the latest footer notice, so an older timer does not clear a newer one. */
let revealStatusToken = 0;

/**
 * Reports a notice after the transcript was scrolled away from its end. Pi
 * appends notices to the end of the transcript, out of view after a scroll,
 * so the notice also shows in the footer for a while. Never throws.
 */
function notifyAfterScroll(ui: RevealUi, message: string): void {
  try {
    ui.notify(message, "info");
  } catch {
    // Nowhere else to report.
  }
  if (ui.setStatus === undefined) {
    return;
  }
  revealStatusToken += 1;
  const token = revealStatusToken;
  try {
    ui.setStatus(REVEAL_STATUS_KEY, message);
  } catch {
    return;
  }
  setTimeout(() => {
    if (token !== revealStatusToken) {
      return;
    }
    try {
      ui.setStatus?.(REVEAL_STATUS_KEY, undefined);
    } catch {
      // The context is gone after a session switch, and its footer with it.
    }
  }, REVEAL_STATUS_MS).unref?.();
}

/**
 * Pi's default key for `app.tools.expand`, from its keybindings docs. Users
 * can rebind it, so notices name the action too.
 */
const TOOLS_EXPAND_HINT = "app.tools.expand (ctrl+o by default)";

/** Expands all tool output through pi's public API. Returns false when that cannot help. */
function expandAllToolOutput(ui: RevealUi): boolean {
  if (ui.setToolsExpanded === undefined) {
    return false;
  }
  try {
    if (ui.getToolsExpanded?.() === true) {
      return false;
    }
    ui.setToolsExpanded(true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Scrolls to a target and reports what happened. When the match is hidden in
 * collapsed tool output, expands that tool's output, or else all tool output,
 * and scrolls to the matched line.
 */
export async function revealTargetAndReport(
  ui: RevealUi,
  tui: TUI | undefined,
  target: RevealTarget,
  afterSwitch: boolean,
): Promise<void> {
  let outcome = await revealInTranscript(tui, target, afterSwitch);
  let expandedNotice: string | undefined;
  if (outcome === "collapsed") {
    if (expandHiddenToolOutput(tui, target)) {
      expandedNotice = `Expanded that tool output to show the match. ${TOOLS_EXPAND_HINT} toggles all tool output.`;
    } else if (expandAllToolOutput(ui)) {
      expandedNotice = `Expanded tool output to show the match. Use ${TOOLS_EXPAND_HINT} to collapse it.`;
    }
    if (expandedNotice !== undefined) {
      outcome = await revealInTranscript(tui, target, false, { afterExpand: true });
    }
  }
  switch (outcome) {
    case "revealed":
      if (expandedNotice !== undefined) {
        notifyAfterScroll(ui, expandedNotice);
      }
      return;
    case "unsupported":
      ui.notify(
        "Scroll up to find the message. Jumping to it needs fullscreen mode (tuiMode).",
        "info",
      );
      return;
    case "collapsed":
      notifyAfterScroll(
        ui,
        expandedNotice === undefined
          ? "Could not expand the tool output that holds the match. The transcript shows that tool call."
          : "Expanded tool output, but could not find the match in it. The transcript shows that tool call.",
      );
      return;
    case "not-found":
      ui.notify(
        "Could not find the message on screen. It may be inside collapsed tool output.",
        "info",
      );
      return;
    default:
      outcome satisfies never;
  }
}

async function revealAndReport(
  ctx: OpeningContext,
  tui: TUI | undefined,
  hit: SearchHit,
  queryText: string,
  afterSwitch: boolean,
): Promise<void> {
  const target = revealTarget(ctx.sessionManager, hit, queryText);
  if (target === undefined) {
    ctx.ui.notify(
      "That message is folded into a compaction summary, so it is not in the transcript.",
      "info",
    );
    return;
  }
  await revealTargetAndReport(ctx.ui, tui, target, afterSwitch);
}

/** Moves to the branch that holds the hit, after asking. Returns false when the user declines or pi is busy. */
async function switchBranch(ctx: OpeningContext, hit: SearchHit): Promise<boolean> {
  const confirmed = await ctx.ui.confirm(
    "Open this branch?",
    `This ${kindLabel(hit)} message is not on the branch you are on. Move to its branch? Pi does not summarize the branch you leave.`,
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
    ctx.ui.notify(
      `Could not switch branch: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return false;
  }
}

/** Notifies through a context that may be stale after a session switch. */
function notifySafely(
  ctx: Pick<ExtensionCommandContext, "ui">,
  message: string,
  type: "info" | "warning" | "error",
): void {
  try {
    ctx.ui.notify(message, type);
  } catch {
    // The old session's context is gone; there is nowhere left to report.
  }
}

/** Handles Enter on a hit. Never throws: problems become notifications. */
export async function openHit(
  ctx: ExtensionCommandContext,
  tui: TUI | undefined,
  hit: SearchHit,
  queryText: string,
): Promise<void> {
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
  const confirmed = await ctx.ui.confirm(
    "Open this session?",
    `This match is in ${where}. Leave the current session and open that one?`,
  );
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
    notifySafely(
      ctx,
      `Could not open that session: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
  }
}
