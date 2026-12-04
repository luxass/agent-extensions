/**
 * session-search: /find searches the current session, /find-all searches
 * every pi session on this machine through a local SQLite index.
 */

import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

import { CurrentSessionSearcher } from "./current-session-search.ts";
import { type FinderScope, FinderOverlay } from "./finder-overlay.ts";
import type { SearchHit } from "./hits.ts";
import { type IndexLocation, IndexSearcher, IndexUpdater } from "./index-client.ts";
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

async function runFinder(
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
  const searcher = new IndexSearcher(location);
  const index = { searcher, updater: updaterFor(location) };

  let tuiForReveal: TUI | undefined;
  let overlay: FinderOverlay | undefined;
  let hit: SearchHit | undefined;
  try {
    hit = await ctx.ui.custom<SearchHit | undefined>(
      (tui, theme, keybindings, done) => {
        tuiForReveal = tui;
        overlay = new FinderOverlay({
          tui,
          theme,
          keybindings,
          done,
          scope,
          initialQuery: args.trim(),
          current,
          index,
          currentSessionFile: sessionManager.getSessionFile(),
          homeDirectory: homedir(),
        });
        return overlay;
      },
      {
        overlay: true,
        overlayOptions: { width: "94%", minWidth: 60, maxHeight: "90%", anchor: "center" },
        blocked: { kind: "question", message: "Find a message" },
      },
    );
  } finally {
    overlay?.dispose();
    searcher.close();
  }
  if (hit !== undefined) {
    await openHit(ctx, tuiForReveal, hit, overlay?.queryText ?? "");
  }
}

export default function sessionSearch(pi: ExtensionAPI): void {
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined;

  pi.registerCommand("find", {
    description: "Search this session, all branches",
    handler: async (args, ctx) => {
      await runFinder(ctx, "current", args);
    },
  });

  pi.registerCommand("find-all", {
    description: "Search every pi session on this machine",
    handler: async (args, ctx) => {
      await runFinder(ctx, "all", args);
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
  });
}
