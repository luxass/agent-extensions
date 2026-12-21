/**
 * session-search: /find searches the current session, /find-all searches
 * every pi session on this machine through a local SQLite index.
 */

import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { requestSessionPins } from "@luxass/message-browser";

import { CurrentSessionSearcher } from "./current-session-search.ts";
import { type FinderResult, type FinderScope, FinderOverlay } from "./finder-overlay.ts";
import type { SearchHit } from "./hits.ts";
import { type IndexLocation, IndexSearchService, IndexUpdater } from "./index-client.ts";
import { type MatchTextSources, readMatchText } from "./match-text.ts";
import { openHit } from "./open-match.ts";

/** Wait after startup before the background index update, so startup stays quick. */
const BACKGROUND_INDEX_DELAY_MS = 4000;

function isInside(child: string, parent: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/**
 * The index lives in the agent cache directory. It covers pi's sessions
 * directory, plus the current session's directory when a custom session
 * directory puts it elsewhere.
 */
function indexLocation(ctx: Pick<ExtensionContext, "sessionManager">): IndexLocation {
  const agentDirectory = getAgentDir();
  const sessionsRoot = join(agentDirectory, "sessions");
  const sessionRoots = [sessionsRoot];
  try {
    const currentDirectory = ctx.sessionManager.getSessionDir();
    if (currentDirectory !== "" && !isInside(currentDirectory, sessionsRoot)) {
      sessionRoots.push(currentDirectory);
    }
  } catch {
    // An in-memory session has no directory to add.
  }
  return {
    databasePath: join(agentDirectory, "cache", "session-search", "index.sqlite"),
    sessionRoots,
  };
}

/** One index updater per process, so /find-all and the startup update share work. */
let sharedUpdater: { key: string; updater: IndexUpdater } | undefined;

function updaterFor(location: IndexLocation): IndexUpdater {
  const key = JSON.stringify(location);
  if (sharedUpdater === undefined || sharedUpdater.key !== key) {
    sharedUpdater?.updater.stop();
    sharedUpdater = { key, updater: new IndexUpdater(location) };
  }
  return sharedUpdater.updater;
}

/**
 * One search worker per process, kept between /find-all opens, so a picker
 * does not wait for a new worker to load the index. It closes when idle and
 * when pi shuts down.
 */
let sharedSearch: { key: string; service: IndexSearchService } | undefined;

function searchServiceFor(location: IndexLocation): IndexSearchService {
  const key = JSON.stringify(location);
  if (sharedSearch === undefined || sharedSearch.key !== key) {
    sharedSearch?.service.close();
    sharedSearch = { key, service: new IndexSearchService(location) };
  }
  return sharedSearch.service;
}

/**
 * Puts the full text of `hit` into the prompt editor at the cursor, as a paste,
 * so a long match collapses like any pasted text and the draft around it stays.
 */
async function insertMatch(
  ctx: ExtensionCommandContext,
  hit: SearchHit,
  sources: MatchTextSources,
): Promise<void> {
  let text: string;
  try {
    text = await readMatchText(hit, sources);
  } catch (error) {
    ctx.ui.notify(
      `Could not insert the match: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return;
  }
  ctx.ui.pasteToEditor(text);
}

async function runFinder(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  scope: FinderScope,
  args: string,
): Promise<void> {
  if (ctx.mode !== "tui") {
    ctx.ui.notify("/find and /find-all need pi's interactive terminal UI.", "error");
    return;
  }
  const sessionManager = ctx.sessionManager;
  const sessionName = sessionManager.getSessionName();
  const current = new CurrentSessionSearcher({
    sessionFile: sessionManager.getSessionFile(),
    sessionId: sessionManager.getSessionId(),
    ...(sessionName === undefined ? {} : { sessionName }),
    cwd: sessionManager.getCwd(),
    entries: sessionManager.getEntries(),
    activeEntryIds: new Set(sessionManager.getBranch().map((entry) => entry.id)),
  });

  const location = indexLocation(ctx);
  const searcher = searchServiceFor(location).openSearcher();
  const index = { searcher, updater: updaterFor(location) };
  const sources: MatchTextSources = { current, index: searcher };

  let tuiForReveal: TUI | undefined;
  let overlay: FinderOverlay | undefined;
  let result: FinderResult | undefined;
  try {
    result = await ctx.ui.custom<FinderResult | undefined>(
      (tui, theme, keybindings, done) => {
        tuiForReveal = tui;
        overlay = new FinderOverlay({
          tui,
          theme,
          keybindings,
          done,
          readMatchText: (hit) => readMatchText(hit, sources),
          copyToClipboard,
          scope,
          initialQuery: args.trim(),
          current,
          pins: requestSessionPins(pi.events, sessionManager.getSessionId()),
          index,
          homeDirectory: homedir(),
        });
        return overlay;
      },
      {
        overlay: true,
        overlayOptions: { width: "90%", minWidth: 60, maxHeight: "85%", anchor: "center" },
        blocked: { kind: "question", message: "Find a message" },
      },
    );
    // Inserting may read the match through the searcher, so it runs before the searcher closes.
    if (result?.action === "insert") {
      await insertMatch(ctx, result.hit, sources);
    }
  } finally {
    overlay?.dispose();
    searcher.close();
  }
  if (result?.action === "open") {
    await openHit(ctx, tuiForReveal, result.hit, overlay?.queryText ?? "");
  }
}

export default function sessionSearch(pi: ExtensionAPI): void {
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined;

  pi.registerCommand("find", {
    description: "Search this session, all branches",
    handler: async (args, ctx) => {
      await runFinder(pi, ctx, "current", args);
    },
  });

  pi.registerCommand("find-all", {
    description: "Search every pi session on this machine",
    handler: async (args, ctx) => {
      await runFinder(pi, ctx, "all", args);
    },
  });

  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup" || ctx.mode !== "tui") {
      return;
    }
    const location = indexLocation(ctx);
    backgroundTimer = setTimeout(() => {
      backgroundTimer = undefined;
      // Failures here are silent; /find-all reports them when the user asks.
      updaterFor(location)
        .update()
        .catch(() => undefined);
    }, BACKGROUND_INDEX_DELAY_MS);
    backgroundTimer.unref?.();
  });

  pi.on("session_shutdown", () => {
    if (backgroundTimer !== undefined) {
      clearTimeout(backgroundTimer);
      backgroundTimer = undefined;
    }
    // Committed index data stays; the worker stops after its current transaction.
    sharedUpdater?.updater.stop();
    sharedSearch?.service.close();
  });
}
