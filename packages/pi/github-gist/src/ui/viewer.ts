import {
  copyToClipboard,
  generateDiffString,
  renderDiff,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
  decodeKittyPrintable,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import {
  errorText,
  gistTitle,
  GistConflictError,
  GIST_FILTERS,
  type GistExplorer,
} from "../explorer.ts";
import { gistDisplayText, gistLabel, gistPromptText, plural, relativeTime } from "../format.ts";
import type { GistClient, GistDetail, GistSummary } from "../gists.ts";
import { FileBodyCache } from "./file-body.ts";
import { createPreviewLoader, hintLine, renderPanel, statusLine } from "./panel.ts";
import { maxScrollTop, scrollWindow } from "./scroll-window.ts";
import { fitLine, lineEnds } from "./text-layout.ts";
import type { ViewerRequest, ViewerTask, ViewState } from "./view-state.ts";

/** Framed view lines around the body: top border, header, two separators, footer, bottom border. */
const FRAME_LINES = 6;

/** Use LF in the review only. Pi's diff otherwise leaves a stray CR on the last line. */
function diffText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n");
  // Avoid marking the previous last line as changed when appending a line.
  return lines.endsWith("\n") ? lines : `${lines}\n`;
}

/** The changed lines of an edit, colored like Pi's edit tool, and a count such as "+3 −1". */
function diffView(before: string, after: string): { lines: string[]; summary: string } {
  const { diff } = generateDiffString(diffText(before), diffText(after));
  const raw = diff.split("\n");
  const added = raw.filter((line) => line.startsWith("+")).length;
  const removed = raw.filter((line) => line.startsWith("-")).length;
  return { lines: renderDiff(gistDisplayText(diff)).split("\n"), summary: `+${added} −${removed}` };
}

/**
 * `/gists`. The first view is a panel with the gist list, its filter tabs, and a preview of the
 * selected gist. Enter opens the reading view with every file of the gist. Edits open the review
 * view with the changes before they are saved. The viewer closes for Pi's text dialogs and
 * returns what it needs; the command opens it again with the same `view`.
 */
export async function showGistViewer(
  ctx: ExtensionCommandContext,
  explorer: GistExplorer,
  client: GistClient,
  view: ViewState,
): Promise<ViewerRequest | undefined> {
  return ctx.ui.custom<ViewerRequest | undefined>(
    (tui, theme, keybindings, done) => {
      const bodies = new FileBodyCache(theme);
      const previews = createPreviewLoader(explorer);
      const redraw = () => tui.requestRender();
      const unsubscribe = explorer.subscribe(redraw);
      let closed = false;

      const close = (request: ViewerRequest | undefined) => {
        if (closed) return;
        closed = true;
        previews.cancel();
        done(request);
      };

      let writing = false;
      const runTask = async (task: ViewerTask & { readOnly?: boolean }) => {
        writing = !task.readOnly;
        view.busy = task.label;
        redraw();
        try {
          const message = await task.run();
          view.notice = message ? { kind: "info", text: message } : undefined;
        } catch (error) {
          view.notice = { kind: "error", text: errorText(error) };
        } finally {
          writing = false;
          view.busy = undefined;
          redraw();
        }
      };

      if (view.task) {
        const task = view.task;
        view.task = undefined;
        void runTask(task);
      }

      const loadedSelection = ():
        | { gist: GistSummary; detail: GistDetail | undefined }
        | undefined => {
        // A rename or unstar can change the panel selection while this gist is open.
        const { gistId } = view.reader;
        const gist =
          explorer.owned?.find((item) => item.id === gistId) ??
          explorer.starred?.find((item) => item.id === gistId);
        if (!gist) return undefined;
        const entry = explorer.detail(gist.id);
        return { gist, detail: entry.state === "loaded" ? entry.detail : undefined };
      };

      // ---- Actions shared by the panel and the reading view ----

      /** Handles a key that acts on the whole gist. Returns false for other keys. */
      const gistAction = (data: string, gist: GistSummary | undefined): boolean => {
        if (data === "n") {
          close({ kind: "new-gist" });
          return true;
        }
        if (!gist) return false;
        const mine = explorer.canEdit(gist);
        if (data === "s") {
          const starred = explorer.isStarred(gist.id);
          void runTask({
            label: starred ? "Removing the star…" : "Starring…",
            run: async () => ((await explorer.toggleStar(gist)) ? "Starred." : "Star removed."),
          });
        } else if (data === "o") {
          void runTask({
            readOnly: true,
            label: "Opening the browser…",
            run: async () => {
              await client.openInBrowser(gist.id);
              return `Opened ${gist.url} in the browser.`;
            },
          });
        } else if (data === "y") {
          void runTask({
            readOnly: true,
            label: "Copying…",
            run: async () => {
              await copyToClipboard(gist.url);
              return `Copied ${gist.url}`;
            },
          });
        } else if (data === "x" && mine) {
          view.confirm = {
            kind: "delete-gist",
            gistId: gist.id,
            title: gistTitle(gist),
            fileCount: gist.files.length,
          };
        } else if (data === "D" && mine) {
          close({ kind: "edit-description", gistId: gist.id });
        } else if ((data === "x" || data === "D") && !mine) {
          view.notice = { kind: "error", text: "Only the owner can change this gist." };
        } else return false;
        return true;
      };

      const handleConfirm = (data: string) => {
        const confirm = view.confirm;
        if (!confirm) return;
        const yes = data === "y";
        const no = data === "n" || keybindings.matches(data, "tui.select.cancel");
        if (!yes && !no) return;
        view.confirm = undefined;
        if (no) return;
        if (confirm.kind === "delete-gist") {
          void runTask({
            label: "Deleting the gist…",
            run: async () => {
              await explorer.deleteGist(confirm.gistId);
              view.mode = "panel";
              view.fullscreen = false;
              return `Deleted “${confirm.title}”.`;
            },
          });
        } else {
          void runTask({
            label: `Removing ${confirm.filename}…`,
            run: async () => {
              await explorer.removeFile(confirm.gistId, confirm.filename);
              return `Removed ${confirm.filename}.`;
            },
          });
        }
      };

      // ---- Panel ----

      const handleSearchInput = (data: string) => {
        if (keybindings.matches(data, "tui.select.cancel")) {
          view.searching = false;
          explorer.setQuery("");
        } else if (keybindings.matches(data, "tui.select.confirm")) view.searching = false;
        else if (matchesKey(data, "backspace")) explorer.setQuery(explorer.query.slice(0, -1));
        else if (keybindings.matches(data, "tui.select.up")) explorer.move(-1);
        else if (keybindings.matches(data, "tui.select.down")) explorer.move(1);
        else {
          const typed =
            decodeKittyPrintable(data) ?? (data.length === 1 && data >= " " ? data : undefined);
          if (typed) explorer.setQuery(explorer.query + typed);
        }
        view.previewScroll = 0;
      };

      const handlePanelInput = (data: string) => {
        if (view.searching) {
          handleSearchInput(data);
          return;
        }
        const gist = explorer.selected();
        const page = Math.max(1, tui.terminal.rows - 16);
        const filterIndex = ["1", "2", "3", "4"].indexOf(data);
        if (keybindings.matches(data, "tui.select.cancel")) close(undefined);
        else if (filterIndex >= 0) {
          explorer.setFilter(GIST_FILTERS[filterIndex] ?? "all");
          view.previewScroll = 0;
        } else if (data === "f") view.fullscreen = !view.fullscreen;
        else if (matchesKey(data, "tab")) view.previewFocused = !view.previewFocused;
        else if (data === "/") view.searching = true;
        else if (data === "r") void explorer.load();
        else if (keybindings.matches(data, "tui.select.confirm")) {
          if (!gist) return;
          previews.cancel();
          view.reader.show(gist.id);
          view.mode = "reading";
          view.fullscreen = true;
        } else if (keybindings.matches(data, "tui.select.up")) {
          if (view.previewFocused) view.previewScroll = Math.max(0, view.previewScroll - 1);
          else {
            explorer.move(-1);
            view.previewScroll = 0;
          }
        } else if (keybindings.matches(data, "tui.select.down")) {
          if (view.previewFocused) view.previewScroll += 1;
          else {
            explorer.move(1);
            view.previewScroll = 0;
          }
        } else if (keybindings.matches(data, "tui.select.pageUp")) {
          view.previewScroll = Math.max(0, view.previewScroll - page);
        } else if (keybindings.matches(data, "tui.select.pageDown")) view.previewScroll += page;
        else gistAction(data, gist);
      };

      // ---- Reading view ----

      const handleReadingInput = (data: string) => {
        const selection = loadedSelection();
        const detail = selection?.detail;
        const file = detail ? view.reader.selectedFile(detail) : undefined;
        const mine = selection ? explorer.canEdit(selection.gist) : false;
        const reader = view.reader;
        if (keybindings.matches(data, "tui.select.cancel")) {
          view.mode = "panel";
          view.fullscreen = false;
        } else if (data === "f") view.fullscreen = !view.fullscreen;
        else if (keybindings.matches(data, "tui.select.pageUp")) reader.scrollBy(-reader.page);
        else if (keybindings.matches(data, "tui.select.pageDown")) reader.scrollBy(reader.page);
        else if (matchesKey(data, "home")) reader.scrollTo(0);
        else if (matchesKey(data, "end")) reader.scrollTo(Number.MAX_SAFE_INTEGER);
        else if (keybindings.matches(data, "tui.select.up")) reader.scrollBy(-1);
        else if (keybindings.matches(data, "tui.select.down")) reader.scrollBy(1);
        else if (!selection || !detail) gistAction(data, selection?.gist);
        else if (data === "t" || matchesKey(data, "tab")) reader.moveCursor(detail, 1);
        else if (data === "T" || matchesKey(data, "shift+t") || matchesKey(data, "shift+tab")) {
          reader.moveCursor(detail, -1);
        } else if (keybindings.matches(data, "tui.select.confirm")) reader.toggleSelected(detail);
        else if (keybindings.matches(data, "app.tools.expand")) reader.toggleAll(detail);
        else if ((data === "c" || data === "p") && file?.truncated) {
          view.notice = {
            kind: "error",
            text: "GitHub returned only part of this file. Press o to open it in the browser.",
          };
        } else if (data === "c" && file) {
          void runTask({
            readOnly: true,
            label: "Copying…",
            run: async () => {
              await copyToClipboard(file.content);
              return `Copied ${file.filename}.`;
            },
          });
        } else if (data === "p" && file) {
          // Pi folds a long paste into a marker, so a large file stays readable in the prompt.
          if (ctx.ui.getEditorText().trimStart().startsWith("!")) {
            view.notice = { kind: "error", text: "Leave shell mode before pasting a gist." };
            return;
          }
          ctx.ui.pasteToEditor(gistPromptText(selection.gist, file));
          close(undefined);
        } else if (["e", "a", "r", "d"].includes(data) && !mine) {
          view.notice = { kind: "error", text: "Only the owner can change this gist." };
        } else if (data === "e" && file) {
          close({ kind: "edit-file", gistId: detail.id, filename: file.filename });
        } else if (data === "a") close({ kind: "add-file", gistId: detail.id });
        else if (data === "r" && file) {
          close({ kind: "rename-file", gistId: detail.id, filename: file.filename });
        } else if (data === "d" && file) {
          if (detail.files.length === 1) {
            view.notice = {
              kind: "error",
              text: "A gist needs at least one file. Press x to delete the whole gist.",
            };
          } else view.confirm = { kind: "remove-file", gistId: detail.id, filename: file.filename };
        } else gistAction(data, selection.gist);
      };

      // ---- Review view ----

      const handleReviewInput = (data: string) => {
        const review = view.review;
        if (!review) {
          view.mode = "reading";
          return;
        }
        if (data === "n" || keybindings.matches(data, "tui.select.cancel")) {
          view.review = undefined;
          view.mode = "reading";
          view.notice = { kind: "info", text: "Edit discarded." };
        } else if (data === "e") {
          close({ kind: "edit-file", gistId: review.gistId, filename: review.filename });
        } else if (data === "y") {
          void runTask({
            label: `Saving ${review.filename}…`,
            run: async () => {
              try {
                await explorer.saveFile(
                  review.gistId,
                  review.filename,
                  review.after,
                  review.baseUpdatedAt,
                );
              } catch (error) {
                if (!(error instanceof GistConflictError)) throw error;
                // The diff now compares with the newest version, and y saves over it.
                const latest = error.latest.files.find((item) => item.filename === review.filename);
                view.review = {
                  ...review,
                  before: latest?.content ?? "",
                  baseUpdatedAt: error.latest.updatedAt,
                  conflict: true,
                };
                view.reviewScroll = 0;
                throw error;
              }
              view.review = undefined;
              view.mode = "reading";
              return `Saved ${review.filename}.`;
            },
          });
        } else if (keybindings.matches(data, "tui.select.pageUp")) view.reviewScroll -= 10;
        else if (keybindings.matches(data, "tui.select.pageDown")) view.reviewScroll += 10;
        else if (keybindings.matches(data, "tui.select.up")) view.reviewScroll -= 1;
        else if (keybindings.matches(data, "tui.select.down")) view.reviewScroll += 1;
        view.reviewScroll = Math.max(0, view.reviewScroll);
      };

      const handleInput = (data: string) => {
        // A failed save or conflict needs the current review to stay open.
        if (view.busy) {
          if (!writing && keybindings.matches(data, "tui.select.cancel")) close(undefined);
          return;
        }
        view.notice = undefined;
        if (view.confirm) handleConfirm(data);
        else if (view.mode === "panel") handlePanelInput(data);
        else if (view.mode === "reading") handleReadingInput(data);
        else handleReviewInput(data);
        redraw();
      };

      // ---- Framed views ----

      const border = (text: string) => theme.fg("borderAccent", text);
      const edge = (left: string, right: string, label: string, width: number) => {
        const fitted = truncateToWidth(label, Math.max(0, width - 4), "…");
        return (
          border(`${left}─`) +
          fitted +
          border(`${"─".repeat(Math.max(0, width - 3 - visibleWidth(fitted)))}${right}`)
        );
      };
      const row = (content: string, inner: number) => {
        const fitted = truncateToWidth(content, inner, "");
        return `${border("│")}${fitted}${" ".repeat(Math.max(0, inner - visibleWidth(fitted)))}${border("│")}`;
      };

      /** A framed view: title, header, body, an optional status line, and the footer hints. */
      const renderFrame = (
        width: number,
        title: string,
        header: string,
        body: (inner: number, height: number) => string[],
        hints: string[],
        ending: string,
      ): string[] => {
        const inner = Math.max(10, width - 2);
        const textWidth = Math.max(1, inner - 2);
        const status = statusLine(theme, explorer, view, textWidth);
        const height = Math.max(
          FRAME_LINES + 3,
          view.fullscreen ? tui.terminal.rows : Math.floor(tui.terminal.rows * 0.85),
        );
        const bodyHeight = height - FRAME_LINES - (status ? 1 : 0);
        return [
          edge("┌", "┐", theme.fg("accent", title), width),
          row(` ${header}`, inner),
          border(`├${"─".repeat(inner)}┤`),
          ...body(inner, bodyHeight).map((line) => row(line, inner)),
          ...(status ? [row(` ${status}`, inner)] : []),
          border(`├${"─".repeat(inner)}┤`),
          row(` ${hintLine(theme, hints, ending, textWidth)}`, inner),
          border(`└${"─".repeat(inner)}┘`),
        ];
      };

      const gistHeader = (gist: GistSummary, detail: GistDetail | undefined, width: number) => {
        const dot = theme.fg("muted", "·");
        // The title is in the frame above, so the header has room for the facts.
        const facts = [
          gist.public ? "public" : "secret",
          plural(gist.files.length, "file"),
          ...(detail ? [plural(detail.revisions, "revision")] : []),
          ...(gist.owner && gist.owner !== explorer.login ? [`by ${gistLabel(gist.owner)}`] : []),
        ].join(` ${dot} `);
        const right = `${explorer.isStarred(gist.id) ? "★ " : ""}updated ${relativeTime(gist.updatedAt)}`;
        return lineEnds(facts, theme.fg("dim", right), width);
      };

      const renderReading = (width: number): string[] => {
        const selection = loadedSelection();
        const gist = selection?.gist;
        const detail = selection?.detail;
        const mine = gist ? explorer.canEdit(gist) : false;
        const expand = keybindings.getKeys("app.tools.expand")[0] ?? "ctrl+o";
        const hints = view.confirm
          ? ["y Yes", "n No"]
          : [
              "↑↓ Scroll",
              "t/T File",
              "Enter Fold",
              ...(mine ? ["e Edit", "a Add", "r Rename", "d Remove", "D Description"] : []),
              "c Copy file",
              "p To prompt",
              "o Browser",
              "s Star",
              ...(mine ? ["x Delete gist"] : []),
              `${expand} Fold all`,
              view.fullscreen ? "f Floating" : "f Fullscreen",
            ];
        const title = gist ? ` ${gistTitle(gist)} ` : " Gist ";
        return renderFrame(
          width,
          title,
          gist
            ? gistHeader(gist, detail, Math.max(1, width - 4))
            : theme.fg("dim", "No gist selected."),
          (inner, height) => {
            if (gist && detail) return view.reader.render(detail, bodies, inner, height, theme);
            const entry = gist ? explorer.detail(gist.id) : undefined;
            const text =
              entry?.state === "error"
                ? theme.fg("error", `Could not load the gist: ${entry.message}`)
                : theme.fg("dim", gist ? "Loading files…" : "The gist is gone.");
            return [fitLine(` ${text}`, inner)];
          },
          hints,
          view.confirm ? "Esc Cancel" : "Esc Back",
        );
      };

      const renderReview = (width: number): string[] => {
        const review = view.review;
        if (!review) return renderReading(width);
        const { lines, summary } = diffView(review.before, review.after);
        const header = review.conflict
          ? theme.fg(
              "warning",
              "Changed on GitHub meanwhile. The diff is against the newest version.",
            )
          : lineEnds(
              theme.bold(gistLabel(review.filename)),
              theme.fg("dim", summary),
              Math.max(1, width - 4),
            );
        return renderFrame(
          width,
          ` Review changes · ${gistLabel(review.filename)} `,
          header,
          (inner, height) => {
            view.reviewScroll = Math.min(view.reviewScroll, maxScrollTop(lines.length, height));
            return scrollWindow(
              lines.map((line) => ` ${line}`),
              view.reviewScroll,
              inner,
              height,
              theme,
            );
          },
          [review.conflict ? "y Save anyway" : "y Save", "e Edit again", "n Discard", "↑↓ Scroll"],
          "Esc Discard",
        );
      };

      const component: Component & { dispose(): void } = {
        render(width) {
          if (view.mode === "reading") return renderReading(width);
          if (view.mode === "review") return renderReview(width);
          return renderPanel({ theme, tui, explorer, view, bodies, previews }, width);
        },
        handleInput,
        // Every mouse event is taken: one that is not goes to the chat behind the viewer.
        handleMouse(event: TuiMouseEvent) {
          if (event.type !== "wheel") return { handled: true, render: false };
          const delta = event.wheelDelta ?? 0;
          if (view.mode === "reading") view.reader.scrollBy(delta);
          else if (view.mode === "review")
            view.reviewScroll = Math.max(0, view.reviewScroll + delta);
          else view.previewScroll = Math.max(0, view.previewScroll + delta);
          return { handled: true };
        },
        invalidate() {
          bodies.clear();
        },
        dispose() {
          previews.cancel();
          unsubscribe();
        },
      };
      return component;
    },
    {
      overlay: true,
      // The TUI reads the getters on every render, so `f` resizes the open overlay.
      overlayOptions: {
        anchor: "center",
        maxHeight: "100%",
        get width() {
          return view.fullscreen ? "100%" : 128;
        },
        get margin() {
          return view.fullscreen ? 0 : 1;
        },
      },
    },
  );
}
