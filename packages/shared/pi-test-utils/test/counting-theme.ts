import type { Theme } from "@earendil-works/pi-coding-agent";

// Give each color a stable code so snapshots do not depend on the order of calls.
function colorCode(color: string): number {
  let hash = 7;
  for (let index = 0; index < color.length; index += 1) {
    hash = (hash * 31 + color.charCodeAt(index)) % 216;
  }
  return 16 + hash;
}

/**
 * Use real terminal escape codes so tests can measure styling work without changing text widths.
 */
export function countingTheme() {
  let calls = 0;
  const style = (open: string, close: string) => (text: string) => {
    calls += 1;
    return `\u001b[${open}m${text}\u001b[${close}m`;
  };
  const theme = {
    fg: (color: string, text: string) => style(`38;5;${colorCode(color)}`, "39")(text),
    bg: (color: string, text: string) => style(`48;5;${colorCode(color)}`, "49")(text),
    bold: style("1", "22"),
    italic: style("3", "23"),
    underline: style("4", "24"),
    strikethrough: style("9", "29"),
    getBgAnsi: (color: string) => `\u001b[48;5;${colorCode(color)}m`,
    getColorMode: () => "truecolor",
    getThinkingBorderColor: (level: string) =>
      style(`38;5;${colorCode(`thinking-${level}`)}`, "39"),
  } satisfies Partial<Theme>;

  return {
    theme: theme as Theme,
    calls: () => calls,
    measure(step: () => void) {
      const before = calls;
      step();
      return calls - before;
    },
  };
}
