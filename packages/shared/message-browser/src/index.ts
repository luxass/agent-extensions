import { Input, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

export { provideSessionPins, requestSessionPins, type SessionPins } from "./pins.ts";

/** Widths exclude the outer frame. The separator occupies three terminal cells. */
export function messagePaneLayout(width: number, minListWidth: number) {
  const listWidth = Math.max(minListWidth, Math.floor(width * 0.41));
  const previewWidth = width - listWidth - 3;
  if (previewWidth < 44) return { split: false, listWidth: width, previewWidth: width };
  return { split: true, listWidth, previewWidth };
}

/** The caller supplies themed text and a three-cell divider, e.g. ` │ `. */
export function messageColumns(
  list: readonly string[],
  preview: readonly string[],
  layout: ReturnType<typeof messagePaneLayout>,
  divider: string,
  height: number,
): string[] {
  return Array.from(
    { length: height },
    (_, row) =>
      truncateToWidth(list[row] ?? "", layout.listWidth, "…", true) +
      divider +
      truncateToWidth(preview[row] ?? "", layout.previewWidth, "…", true),
  );
}

/** Start with the cursor after the initial query or label, not at column zero. */
export function messageBrowserInput(value = "") {
  const input = new Input({ prompt: "> " });
  input.setValue(value.replace(/\p{Cc}/gu, " "));
  input.handleInput("\x05");
  return input;
}

/** Cursor movement and editing shortcuts must not restart a search. */
export function editMessageQuery(input: Input, data: string): string | undefined {
  const before = input.getValue();
  input.handleInput(data);
  const after = input.getValue();
  return before === after ? undefined : after;
}

export function messageBrowserAction(data: string) {
  if (data === "\x1bp" || matchesKey(data, "alt+p")) return "pin";
  if (matchesKey(data, "ctrl+x")) return "copy";
  if (matchesKey(data, "up")) return "up";
  if (matchesKey(data, "down")) return "down";
  return undefined;
}
