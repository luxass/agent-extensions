import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { restoreGistFormatting } from "./edit-format.ts";
import { fileNameProblem, gistTitle, type GistExplorer } from "./explorer.ts";
import { gistLabel, hasGistControls } from "./format.ts";
import type { ViewerRequest, ViewState } from "./ui/view-state.ts";

/** The dialogs a request uses. `ctx.ui` provides them in Pi. Tests pass a fake. */
export type RequestDialogs = Pick<ExtensionCommandContext["ui"], "editor" | "input" | "select">;

/**
 * Keeps the final line break the original file had. Pi's editor can drop it, and the diff would
 * then show a change the user did not make.
 */
export function keepFinalNewline(original: string, edited: string): string {
  if (original.endsWith("\n") && !edited.endsWith("\n")) return `${edited}\n`;
  return edited;
}

/** One line of description text: line breaks become spaces. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Runs the Pi dialogs that a viewer request needs, then sets up `view` for the next opening of
 * the viewer: a review of the edit, a notice, or a task that saves the change.
 */
export async function runViewerRequest(
  dialogs: RequestDialogs,
  explorer: GistExplorer,
  view: ViewState,
  request: ViewerRequest,
): Promise<void> {
  const error = (text: string) => {
    view.notice = { kind: "error", text };
  };

  if (request.kind === "new-gist") {
    const description = await dialogs.input("Description of the new gist", "What is it about?");
    if (description === undefined) return;
    const visibility = await dialogs.select("Who can see the new gist?", [
      "Secret: only people with the link",
      "Public: listed on your profile",
    ]);
    if (visibility === undefined) return;
    const filename = (await dialogs.input("Name of the first file", "notes.md"))?.trim();
    if (!filename) return;
    const problem = fileNameProblem(filename, undefined);
    if (problem) return error(problem);
    const content = await dialogs.editor(`New gist: ${gistLabel(filename)}`, "");
    if (content === undefined) return;
    if (!content.trim()) return error("Not created: GitHub does not accept an empty file.");
    view.task = {
      label: "Creating the gist…",
      run: async () => {
        const detail = await explorer.create({
          description: oneLine(description),
          public: visibility.startsWith("Public"),
          files: { [filename]: content },
        });
        view.reader.show(detail.id);
        view.mode = "reading";
        view.fullscreen = true;
        return `Created “${gistTitle(detail)}”.`;
      },
    };
    return;
  }

  const detail = explorer.loadedDetail(request.gistId);
  if (!detail) return error("The gist is not loaded. Press r in the list to reload.");

  if (request.kind === "edit-description") {
    if (hasGistControls(detail.description)) {
      return error("This description contains control characters. Edit it on GitHub.");
    }
    const text = await dialogs.editor("Gist description", detail.description);
    if (text === undefined) return;
    const description = oneLine(text);
    if (description === detail.description) return;
    view.task = {
      label: "Saving the description…",
      run: async () => {
        await explorer.setDescription(detail.id, description);
        return "Description saved.";
      },
    };
    return;
  }

  if (request.kind === "add-file") {
    const filename = (await dialogs.input("Name of the new file", "notes.md"))?.trim();
    if (!filename) return;
    const problem = fileNameProblem(filename, detail.files);
    if (problem) return error(problem);
    const content = await dialogs.editor(`New file: ${gistLabel(filename)}`, "");
    if (content === undefined) return;
    if (!content.trim()) return error("Not added: GitHub does not accept an empty file.");
    view.task = {
      label: `Adding ${filename}…`,
      run: async () => {
        await explorer.addFile(detail.id, filename, content);
        view.reader.selectFile(filename);
        return `Added ${filename}.`;
      },
    };
    return;
  }

  const file = detail.files.find((item) => item.filename === request.filename);
  if (!file) return error(`${request.filename} is no longer in this gist.`);

  if (request.kind === "rename-file") {
    const label = gistLabel(file.filename);
    const newName = (await dialogs.input(`New name for ${label}`, label))?.trim();
    if (!newName || newName === file.filename) return;
    const problem = fileNameProblem(newName, detail.files);
    if (problem) return error(problem);
    view.task = {
      label: `Renaming ${file.filename}…`,
      run: async () => {
        await explorer.renameFile(detail.id, file.filename, newName);
        view.reader.selectFile(newName);
        return `Renamed ${file.filename} to ${newName}.`;
      },
    };
    return;
  }

  // Edit: from the reading view, or again from the review of an earlier edit.
  if (file.truncated) {
    return error("This file is too large to edit here. Press o to edit it in the browser.");
  }
  const pending =
    view.review?.gistId === detail.id && view.review.filename === file.filename
      ? view.review
      : undefined;
  const before = pending?.before ?? file.content;
  const original = pending?.after ?? file.content;
  if (hasGistControls(original)) {
    return error("This file contains control characters. Edit it on GitHub.");
  }
  const edited = await dialogs.editor(`Edit ${gistLabel(file.filename)}`, original);
  // Cancelling the editor keeps an earlier pending edit, and leaves the file unchanged otherwise.
  if (edited === undefined) return;
  const after = restoreGistFormatting(original, keepFinalNewline(original, edited));
  if (after === before) {
    view.review = undefined;
    view.mode = "reading";
    view.notice = { kind: "info", text: "No changes." };
    return;
  }
  if (!after.trim()) {
    return error("GitHub does not accept an empty file. Press d to remove the file instead.");
  }
  view.review = {
    gistId: detail.id,
    filename: file.filename,
    before,
    after,
    baseUpdatedAt: pending?.baseUpdatedAt ?? detail.updatedAt,
    conflict: pending?.conflict ?? false,
  };
  view.reviewScroll = 0;
  view.mode = "review";
}
