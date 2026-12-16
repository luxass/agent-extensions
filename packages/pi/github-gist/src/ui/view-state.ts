import { GistReader } from "./gist-reader.ts";

/** A change that waits for y or n in the footer. */
export type Confirmation =
  | { kind: "delete-gist"; gistId: string; title: string; fileCount: number }
  | { kind: "remove-file"; gistId: string; filename: string };

/** An edited file that waits for the user to look at the changes and save them. */
export interface PendingEdit {
  gistId: string;
  filename: string;
  /** The file as it is on GitHub. */
  before: string;
  after: string;
  /** `updated_at` of the gist that `before` came from. A save checks that it is unchanged. */
  baseUpdatedAt: string;
  /** True after a save found newer changes on GitHub. `before` is then the newer content. */
  conflict: boolean;
}

/**
 * What the viewer closes for: a Pi dialog for text. The command runs the dialog and opens the
 * viewer again.
 */
export type ViewerRequest =
  | { kind: "edit-file"; gistId: string; filename: string }
  | { kind: "add-file"; gistId: string }
  | { kind: "rename-file"; gistId: string; filename: string }
  | { kind: "edit-description"; gistId: string }
  | { kind: "new-gist" };

export interface Notice {
  kind: "info" | "error";
  text: string;
}

/** Work the viewer runs while it shows `label`. It returns the notice to show when done. */
export interface ViewerTask {
  label: string;
  run: () => Promise<string | undefined>;
}

/** Everything the viewer keeps while it is closed for a dialog. */
export interface ViewState {
  mode: "panel" | "reading" | "review";
  fullscreen: boolean;
  /** True when Up and Down scroll the preview, false when they move in the list. */
  previewFocused: boolean;
  previewScroll: number;
  /** Index of the first gist drawn, so a long list scrolls with the selection. */
  listStart: number;
  searching: boolean;
  confirm: Confirmation | undefined;
  review: PendingEdit | undefined;
  reviewScroll: number;
  notice: Notice | undefined;
  busy: string | undefined;
  /** Work to start when the viewer opens again after a dialog. */
  task: ViewerTask | undefined;
  readonly reader: GistReader;
}

export function createViewState(): ViewState {
  return {
    mode: "panel",
    fullscreen: false,
    previewFocused: false,
    previewScroll: 0,
    listStart: 0,
    searching: false,
    confirm: undefined,
    review: undefined,
    reviewScroll: 0,
    notice: undefined,
    busy: undefined,
    task: undefined,
    reader: new GistReader(),
  };
}
