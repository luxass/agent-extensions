import { basename } from "node:path";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { keyText, VERSION } from "@earendil-works/pi-coding-agent";
import {
  backgroundAnsi,
  foregroundAnsi,
  isAppleTerminalSession,
  rgbColor,
  type TerminalColorMode,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

/**
 * Extension commands the header advertises, in display order, with their descriptions. Each
 * one shows only when an installed package registers it.
 */
export const HEADER_COMMANDS = [
  { name: "resources", description: "loaded resources" },
  { name: "find", description: "search sessions" },
  { name: "btw", description: "side question" },
] as const;

// Pi's brand colors. Pi does not export its logo, so this copies `piLogoLines()` and
// `piWordmark()` from Pi's pi-logo.ts. The colors stay the same in every theme.
const PI_CORAL = rgbColor(228, 138, 122);
const PI_BLUE = rgbColor(79, 142, 179);
const PI_YELLOW = rgbColor(234, 182, 93);
const RESET = "\u001b[0m";
/** Columns the half-block logo uses, plus the space after it. */
const PI_LOGO_GUTTER = 5;

const CARD_MAX_WIDTH = 76;
/** Narrower panes get the rows without the frame. */
const CARD_MIN_WIDTH = 40;
/** Spaces between the frame and the content. */
const CARD_PADDING = 2;
/** Spaces between a name and its description, and between the two columns. */
const ENTRY_GAP = 2;
const COLUMN_GAP = 5;

/** Pi's 4-cell, 2-line half-block logo, in the terminal's color mode. */
function piLogoLines(mode: TerminalColorMode): [string, string] {
  const fg = (color: typeof PI_CORAL) => foregroundAnsi(color, mode);
  const top = `${fg(PI_CORAL)}${backgroundAnsi(PI_BLUE, mode)}▀${RESET}${fg(PI_CORAL)}▀█${RESET} `;
  const bottom = `${fg(PI_BLUE)}█▀${RESET} ${fg(PI_YELLOW)}█${RESET}`;
  return [top, bottom];
}

/** "Pi" in the logo's coral and yellow, for terminals that cannot draw the logo. */
function piWordmark(mode: TerminalColorMode): string {
  return `${foregroundAnsi(PI_CORAL, mode)}P${RESET}${foregroundAnsi(PI_YELLOW, mode)}i${RESET}`;
}

/** Pads styled text with spaces to a visible width, cutting it with "…" when too long. */
function fitToWidth(text: string, width: number): string {
  const clipped = truncateToWidth(text, Math.max(0, width), "…");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** A name and its description, such as a command or a key binding. */
interface HeaderEntry {
  name: string;
  description: string;
}

interface HeaderOptions {
  theme: Theme;
  width: number;
  project: string;
  model: Pick<NonNullable<ExtensionContext["model"]>, "provider" | "id" | "reasoning"> | undefined;
  thinking: ReturnType<ExtensionAPI["getThinkingLevel"]>;
  interruptKey: string;
  thinkingKey: string;
  /** The advertised extension commands that are available, without the slash. */
  commands: readonly HeaderEntry[];
  /** False in Apple Terminal, which draws gaps in half blocks. */
  showLogo: boolean;
}

/**
 * Renders the startup header: a rounded card with Pi's logo, the version, the project, the
 * model and thinking level, then the extension commands and key hints in two aligned columns.
 */
export function renderHeader({
  theme,
  width,
  project,
  model,
  thinking,
  interruptKey,
  thinkingKey,
  commands,
  showLogo,
}: HeaderOptions): string[] {
  if (width < 1) return [""];

  const dim = (text: string) => theme.fg("dim", text);
  const muted = (text: string) => theme.fg("muted", text);
  const accent = (text: string) => theme.fg("accent", text);
  const strong = (text: string) => theme.bold(theme.fg("text", text));

  const boxed = width >= CARD_MIN_WIDTH;
  const cardWidth = boxed ? Math.min(CARD_MAX_WIDTH, width - 1) : width;
  const contentWidth = boxed ? cardWidth - 2 - CARD_PADDING * 2 : width - 1;

  // Identity and session, beside and under the logo.
  const mode = theme.getColorMode();
  const [logoTop, logoBottom] = showLogo ? piLogoLines(mode) : [piWordmark(mode), ""];
  const gutter = " ".repeat(showLogo ? PI_LOGO_GUTTER : 0);
  const title = `${strong("Pi")} ${dim(`v${VERSION}`)}`;
  const modelLabel = model
    ? `${dim(`${model.provider}/`)}${muted(model.id)}`
    : muted("model pending");
  const thinkingLabel = model?.reasoning
    ? `${dim("thinking ")}${theme.getThinkingBorderColor(thinking)(thinking)}`
    : "";
  const identityRows = showLogo
    ? [`${logoTop} ${title}`, `${logoBottom} ${strong(project)}`]
    : [`${logoTop} ${dim(`v${VERSION}`)}`, strong(project)];
  const sessionRow = thinkingLabel
    ? `${gutter}${modelLabel}${dim("  ·  ")}${thinkingLabel}`
    : `${gutter}${modelLabel}`;
  if (visibleWidth(sessionRow) <= contentWidth) {
    identityRows.push(sessionRow);
  } else {
    identityRows.push(
      `${gutter}${modelLabel}`,
      ...(thinkingLabel ? [`${gutter}${thinkingLabel}`] : []),
    );
  }

  // Commands on the left, key hints on the right.
  const commandEntries = commands.map(({ name, description }) => ({
    name: `/${name}`,
    description,
  }));
  const keyEntries: HeaderEntry[] = [
    ...(interruptKey ? [{ name: interruptKey, description: "interrupt" }] : []),
    ...(model?.reasoning && thinkingKey ? [{ name: thinkingKey, description: "thinking" }] : []),
    { name: "!", description: "bash" },
    { name: "/", description: "all commands" },
  ];
  const entryRows = (
    entries: readonly HeaderEntry[],
    style: (text: string) => string,
  ): { rows: string[]; width: number } => {
    const nameWidth = Math.max(0, ...entries.map((entry) => visibleWidth(entry.name)));
    const rows = entries.map(
      (entry) =>
        `${style(entry.name)}${" ".repeat(nameWidth - visibleWidth(entry.name) + ENTRY_GAP)}${muted(entry.description)}`,
    );
    return { rows, width: Math.max(0, ...rows.map(visibleWidth)) };
  };
  const commandColumn = entryRows(commandEntries, accent);
  const keyColumn = entryRows(keyEntries, dim);

  let hintRows: string[];
  if (commandColumn.rows.length === 0) {
    hintRows = keyColumn.rows;
  } else if (commandColumn.width + COLUMN_GAP + keyColumn.width <= contentWidth) {
    const rowCount = Math.max(commandColumn.rows.length, keyColumn.rows.length);
    hintRows = Array.from({ length: rowCount }, (_, index) => {
      const left = fitToWidth(commandColumn.rows[index] ?? "", commandColumn.width);
      return `${left}${" ".repeat(COLUMN_GAP)}${keyColumn.rows[index] ?? ""}`.trimEnd();
    });
  } else {
    hintRows = [...commandColumn.rows, "", ...keyColumn.rows];
  }

  const body = [...identityRows, "", ...hintRows];
  if (!boxed) {
    return ["", ...body.map((row) => truncateToWidth(` ${row}`, width, "…")), ""];
  }

  const border = (text: string) => theme.fg("borderMuted", text);
  const padding = " ".repeat(CARD_PADDING);
  const cardRow = (text = "") =>
    ` ${border("│")}${padding}${fitToWidth(text, contentWidth)}${padding}${border("│")}`;
  return [
    "",
    ` ${border(`╭${"─".repeat(cardWidth - 2)}╮`)}`,
    cardRow(),
    ...body.map((row) => cardRow(row)),
    cardRow(),
    ` ${border(`╰${"─".repeat(cardWidth - 2)}╯`)}`,
    "",
  ];
}

/** Everything a header render depends on besides the theme. */
type HeaderInputs = Omit<HeaderOptions, "theme" | "model"> & {
  provider: string | undefined;
  id: string | undefined;
  reasoning: boolean | undefined;
};

function sameHeaderInputs(a: HeaderInputs, b: HeaderInputs): boolean {
  return (
    a.width === b.width &&
    a.project === b.project &&
    a.provider === b.provider &&
    a.id === b.id &&
    a.reasoning === b.reasoning &&
    a.thinking === b.thinking &&
    a.interruptKey === b.interruptKey &&
    a.thinkingKey === b.thinkingKey &&
    a.commands === b.commands &&
    a.showLogo === b.showLogo
  );
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    const project = basename(ctx.cwd) || "workspace";
    // pi.getCommands() rebuilds every command, so look once. Commands change on /reload,
    // which starts the session again and sets a new header.
    const available = new Set(pi.getCommands().map((command) => command.name));
    const commands = HEADER_COMMANDS.filter((command) => available.has(command.name));
    const showLogo = !isAppleTerminalSession();

    ctx.ui.setHeader((_tui, theme) => {
      // Pi renders the header every frame. Rebuild it only when an input changes, and on
      // invalidate(), which Pi calls when the theme changes.
      let cached: { inputs: HeaderInputs; lines: string[] } | undefined;
      return {
        render(width: number) {
          const model = ctx.model;
          const inputs: HeaderInputs = {
            width,
            project,
            provider: model?.provider,
            id: model?.id,
            reasoning: model?.reasoning,
            thinking: pi.getThinkingLevel(),
            // Cheap, and /reload reloads key bindings only after session_start.
            interruptKey: keyText("app.interrupt"),
            thinkingKey: keyText("app.thinking.cycle"),
            commands,
            showLogo,
          };
          if (cached && sameHeaderInputs(cached.inputs, inputs)) return cached.lines;
          const lines = renderHeader({ ...inputs, theme, model });
          cached = { inputs, lines };
          return lines;
        },
        invalidate() {
          cached = undefined;
        },
      };
    });
  });
}
