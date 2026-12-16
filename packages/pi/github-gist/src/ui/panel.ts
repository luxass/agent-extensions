import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type TUI } from "@earendil-works/pi-tui";

import { GIST_FILTERS, gistTitle, type GistExplorer, type GistFilter } from "../explorer.ts";
import { formatSize, gistLabel, plural, relativeTime } from "../format.ts";
import type { GistSummary } from "../gists.ts";
import type { FileBodyCache } from "./file-body.ts";
import { maxScrollTop, scrollWindow } from "./scroll-window.ts";
import { cutPlainText, fitLine, lineEnds } from "./text-layout.ts";
import type { ViewState } from "./view-state.ts";

/** Delay uncached previews until the selection has settled. One timer per open panel. */
export function createPreviewLoader(explorer: GistExplorer) {
  let selected: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    selected = undefined;
  }

  function preview(id: string) {
    if (selected !== id) {
      cancel();
      selected = id;
      if (!explorer.loadedDetail(id)) {
        timer = setTimeout(() => {
          timer = undefined;
          explorer.detail(id);
        }, 120);
      }
    }
    if (timer && !explorer.loadedDetail(id)) return undefined;
    return explorer.detail(id);
  }

  return { preview, cancel };
}

/** What the panel draws from. */
export interface PanelContext {
  theme: Theme;
  tui: TUI;
  explorer: GistExplorer;
  view: ViewState;
  bodies: FileBodyCache;
  previews: ReturnType<typeof createPreviewLoader>;
}

const FILTER_LABELS: Record<GistFilter, string> = {
  all: "All",
  public: "Public",
  secret: "Secret",
  starred: "Starred",
};

/** Files listed in the preview before "+N more". */
const PREVIEW_FILE_LIMIT = 6;

/** The keys that apply now, on the left, and the way out on the right. Hints that do not fit are left out. */
export function hintLine(
  theme: Theme,
  hints: readonly string[],
  ending: string,
  width: number,
): string {
  const right = width < 28 ? "Esc" : ending;
  const budget = Math.max(0, width - visibleWidth(right) - 2);
  let left = "";
  for (const hint of hints) {
    const gap = left ? "   " : "";
    if (visibleWidth(left + gap + hint) > budget) continue;
    left += gap + hint;
  }
  return theme.fg("muted", lineEnds(left, right, width));
}

/**
 * The line above the footer: a question that waits for y or n, work in progress, the search
 * being typed, or the result of the last action. Undefined when there is nothing to say.
 */
export function statusLine(
  theme: Theme,
  explorer: GistExplorer,
  view: ViewState,
  width: number,
): string | undefined {
  const { confirm } = view;
  if (confirm?.kind === "delete-gist") {
    const files = plural(confirm.fileCount, "file");
    return fitLine(
      theme.fg(
        "warning",
        // The warning comes first, so a narrow terminal cuts the title and not the warning.
        `Delete for good (${files}): “${confirm.title}”?`,
      ),
      width,
    );
  }
  if (confirm?.kind === "remove-file") {
    return fitLine(
      theme.fg("warning", `Remove ${gistLabel(confirm.filename)}? Older revisions keep it.`),
      width,
    );
  }
  if (view.busy) return fitLine(theme.fg("accent", gistLabel(view.busy)), width);
  if (view.searching) {
    return fitLine(`${theme.fg("accent", "/")} ${explorer.query}${theme.fg("accent", "▏")}`, width);
  }
  if (view.notice) {
    return fitLine(
      theme.fg(view.notice.kind === "error" ? "error" : "success", gistLabel(view.notice.text)),
      width,
    );
  }
  // With no rows the empty panel already shows this error.
  if (view.mode === "panel" && explorer.loadError && explorer.rows().length) {
    return fitLine(theme.fg("error", `Reload failed: ${explorer.loadError}`), width);
  }
  return undefined;
}

/** The filter tabs with their counts, and the search at the right while one is set. */
function filterTabs(context: PanelContext, width: number): string {
  const { theme, explorer } = context;
  const counts = explorer.counts();
  const tabs = GIST_FILTERS.map((filter, index) => {
    const label = `${index + 1} ${FILTER_LABELS[filter]} ${counts[filter]}`;
    return explorer.filter === filter
      ? theme.fg("accent", theme.bold(label))
      : theme.fg("muted", label);
  }).join("   ");
  if (!explorer.query || context.view.searching) return fitLine(tabs, width);
  return lineEnds(tabs, theme.fg("dim", `/ ${explorer.query}`), width);
}

/** "secret · 3 files · 2h ago", and a star for a starred gist. */
function gistFacts(explorer: GistExplorer, gist: GistSummary): string {
  return [
    gist.public ? "public" : "secret",
    plural(gist.files.length, "file"),
    ...(explorer.isStarred(gist.id) ? ["★"] : []),
  ].join(" · ");
}

/**
 * The gist list. Each gist takes two lines: its description, then its facts and age. `compact`
 * rows have no blank line between gists.
 */
function renderList(
  context: PanelContext,
  width: number,
  height: number,
  compact: boolean,
): string[] {
  const { theme, explorer, view } = context;
  const rows = explorer.rows();
  const selectedId = explorer.selected()?.id;
  const rowHeight = compact ? 2 : 3;
  const slots = Math.max(1, Math.floor(height / rowHeight));
  const index = Math.max(
    0,
    rows.findIndex((gist) => gist.id === selectedId),
  );
  view.listStart = Math.max(0, Math.min(view.listStart, index, Math.max(0, rows.length - slots)));
  if (index >= view.listStart + slots) view.listStart = index - slots + 1;

  const lines: string[] = [];
  for (const gist of rows.slice(view.listStart, view.listStart + slots)) {
    const selected = gist.id === selectedId;
    const marker = selected ? theme.fg(view.previewFocused ? "muted" : "accent", "▌ ") : "  ";
    // Text is cut before it is colored, so the selection background reaches the row's end.
    const title = cutPlainText(gistTitle(gist), width - 2);
    const first = fitLine(`${marker}${selected ? theme.bold(title) : title}`, width);
    const age = relativeTime(gist.updatedAt);
    const facts = cutPlainText(
      gistFacts(explorer, gist),
      Math.max(0, width - 4 - visibleWidth(age)),
    );
    const second = lineEnds(`${marker}${theme.fg("muted", facts)}`, theme.fg("dim", age), width);
    lines.push(
      selected ? theme.bg("selectedBg", first) : first,
      selected ? theme.bg("selectedBg", second) : second,
    );
    if (!compact) lines.push("");
  }
  return lines;
}

/** Why the list is empty, or undefined when it has gists. */
function emptyListText(explorer: GistExplorer): string | undefined {
  if (explorer.rows().length) return undefined;
  if (explorer.loading && !explorer.owned) return "Loading your gists…";
  if (explorer.loadError) return `Could not load gists: ${explorer.loadError}`;
  if (explorer.query) return `No gists match “${explorer.query}”.`;
  if (explorer.filter === "starred") return "No starred gists.";
  return "No gists here yet. Press n to create one.";
}

/** Every line of the selected gist's preview: its title, facts, files, and first file. */
function previewLines(context: PanelContext, gist: GistSummary, width: number): string[] {
  const { theme, explorer, bodies } = context;
  const facts = [
    gist.public ? "public" : "secret",
    plural(gist.files.length, "file"),
    `updated ${relativeTime(gist.updatedAt)}`,
    ...(explorer.isStarred(gist.id) ? ["★ starred"] : []),
    ...(gist.owner && gist.owner !== explorer.login ? [`by ${gistLabel(gist.owner)}`] : []),
  ].join(" · ");
  const lines = [
    fitLine(theme.bold(gistTitle(gist)), width),
    fitLine(theme.fg("muted", facts), width),
    "",
  ];

  for (const file of gist.files.slice(0, PREVIEW_FILE_LIMIT)) {
    const details = [gistLabel(file.language ?? ""), formatSize(file.size)]
      .filter(Boolean)
      .join(" · ");
    lines.push(
      fitLine(
        `${theme.fg("accent", "•")} ${gistLabel(file.filename)}  ${theme.fg("dim", details)}`,
        width,
      ),
    );
  }
  if (gist.files.length > PREVIEW_FILE_LIMIT) {
    lines.push(theme.fg("dim", `  +${gist.files.length - PREVIEW_FILE_LIMIT} more`));
  }
  lines.push("");

  const entry = context.previews.preview(gist.id);
  if (!entry || entry.state === "loading") lines.push(theme.fg("dim", "Loading files…"));
  else if (entry.state === "error")
    lines.push(theme.fg("error", `Could not load the gist: ${entry.message}`));
  else {
    const file = entry.detail.files[0];
    if (file) {
      const label = ` ${gistLabel(file.filename)} `;
      lines.push(
        theme.fg("dim", `──${label}${"─".repeat(Math.max(0, width - visibleWidth(label) - 2))}`),
      );
      lines.push(...bodies.lines(gist.id, file, width));
    }
  }
  return lines;
}

/** The preview window of `height` lines. The scroll stays inside the preview's lines. */
function renderPreview(
  context: PanelContext,
  gist: GistSummary | undefined,
  width: number,
  height: number,
): string[] {
  const { theme, explorer, view } = context;
  if (!gist) {
    context.previews.cancel();
    const text = emptyListText(explorer) ?? "";
    return [theme.fg(explorer.loadError ? "error" : "muted", text)];
  }
  const lines = previewLines(context, gist, Math.max(1, width - 1));
  view.previewScroll = Math.max(
    0,
    Math.min(view.previewScroll, maxScrollTop(lines.length, height)),
  );
  return scrollWindow(lines, view.previewScroll, width, height, theme);
}

/** The panel's footer hints for the selected gist. */
function panelHints(context: PanelContext, gist: GistSummary | undefined): string[] {
  const { explorer, view } = context;
  if (view.confirm) return ["y Yes", "n No"];
  if (view.searching) return ["Enter Done", "Esc Clear"];
  const mine = gist !== undefined && explorer.canEdit(gist);
  return [
    ...(gist ? ["Enter Open"] : []),
    "/ Search",
    "n New",
    ...(gist ? ["s Star"] : []),
    ...(mine ? ["x Delete"] : []),
    ...(gist ? ["o Browser", "y Copy URL"] : []),
    view.previewFocused ? "Tab List" : "Tab Preview",
    "r Reload",
  ];
}

/**
 * The first view of `/gists`: a rounded panel with the filter tabs, the gist list, and the
 * selected gist's preview. From 104 columns the list and the preview are side by side. Below
 * that the list is on top and the preview is under it.
 */
export function renderPanel(context: PanelContext, width: number): string[] {
  const { theme, tui, explorer, view } = context;
  const inner = Math.max(1, width - 6);
  const terminalHeight = Math.max(1, tui.terminal.rows - (view.fullscreen ? 0 : 4));
  const maximum = view.fullscreen ? terminalHeight : Math.min(36, terminalHeight);
  const status = statusLine(theme, explorer, view, inner);
  const available = Math.max(4, maximum - 9 - (status ? 1 : 0));
  const gist = explorer.selected();

  const edge = (text: string): string => theme.fg("borderMuted", text);
  const line = (text = ""): string => `${edge("│")}  ${fitLine(text, inner)}  ${edge("│")}`;
  const rule = (left: string, right: string): string =>
    edge(left + "─".repeat(Math.max(0, width - 2)) + right);

  const counts = explorer.counts();
  const title =
    theme.fg("accent", theme.bold("Gists")) +
    theme.fg(
      "dim",
      explorer.login ? `   ${plural(counts.all, "gist")} · ${gistLabel(explorer.login)}` : "",
    );
  const expand = theme.fg("dim", view.fullscreen ? "f Restore" : "f Fullscreen");

  let body: string[];
  const wide = width >= 104;
  const empty = emptyListText(explorer);
  if (wide) {
    const listWidth = Math.min(44, Math.floor(inner * 0.38));
    const rightWidth = Math.max(1, inner - listWidth - 3);
    const left = empty ? [] : renderList(context, listWidth, available, false);
    const right = renderPreview(context, gist, rightWidth, available);
    const divider = theme.fg(view.previewFocused ? "borderAccent" : "borderMuted", "│");
    body = [];
    for (let index = 0; index < available; index++) {
      body.push(`${fitLine(left[index] ?? "", listWidth)} ${divider} ${right[index] ?? ""}`);
    }
  } else if (empty || !gist) {
    body = renderPreview(context, undefined, inner, available);
  } else {
    // The list takes up to half of the rows, and the preview gets the rest.
    const listHeight = Math.max(2, Math.min(explorer.rows().length * 2, Math.floor(available / 2)));
    body = renderList(context, inner, listHeight, true);
    body.push(edge("─".repeat(inner)));
    body.push(...renderPreview(context, gist, inner, Math.max(1, available - body.length)));
  }
  while (body.length < available) body.push("");

  const lines = [
    rule("╭", "╮"),
    line(lineEnds(title, expand, inner)),
    line(),
    line(filterTabs(context, inner)),
    line(),
    ...body.slice(0, available).map((text) => line(text)),
    line(),
  ];
  if (status) lines.push(line(status));
  const ending = view.confirm || view.searching ? "Esc Cancel" : "Esc Close";
  lines.push(
    rule("├", "┤"),
    line(hintLine(theme, panelHints(context, gist), ending, inner)),
    rule("╰", "╯"),
  );
  return lines.map((text) => truncateToWidth(text, width));
}
