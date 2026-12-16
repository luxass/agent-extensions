/**
 * Pi expands tabs to four spaces. Match lines in that form so an
 * insertion does not shift the original formatting onto the wrong lines.
 * Between matches, pair changed lines only if the two gaps have equal size.
 */
function matchOriginalLines(original: string[], edited: string[]): (number | undefined)[] {
  const positions = new Map<string, number[]>();
  // Store duplicate positions backwards so each one can be consumed with pop().
  for (let i = original.length - 1; i >= 0; i--) {
    const line = original[i]!.replaceAll("\t", "    ");
    const indices = positions.get(line);
    if (indices) indices.push(i);
    else positions.set(line, [i]);
  }

  const matches = edited.map((line) => positions.get(line)?.pop());
  let oldStart = 0;
  let newStart = 0;
  // The end of the file also closes a gap of changed lines.
  for (let i = 0; i <= matches.length; i++) {
    const next = i === matches.length ? original.length : matches[i];
    if (next === undefined) continue;
    if (next - oldStart === i - newStart) {
      for (let j = newStart; j < i; j++) matches[j] = oldStart + (j - newStart);
    }
    oldStart = next + 1;
    newStart = i + 1;
  }
  return matches;
}

/**
 * Reuse exact source lines where possible. On changed lines, restore only
 * unchanged indentation: four new spaces inside text need not mean a tab.
 */
function restoreLine(original: string, edited: string): string {
  if (original.replaceAll("\t", "    ") === edited) return original;
  const indent = /^[ \t]*/.exec(original)?.[0] ?? "";
  const spaces = /^ */.exec(edited)?.[0] ?? "";
  return indent.replaceAll("\t", "    ") === spaces ? indent + edited.slice(spaces.length) : edited;
}

/**
 * Restore the tabs and line endings lost when Pi loaded the editor prefill.
 * New lines use the file's first line ending and keep their typed indentation.
 */
export function restoreGistFormatting(original: string, edited: string): string {
  if (!/[\t\r]/.test(original)) return edited;
  const endings = original.match(/\r\n?|\n/g) ?? [];
  if (!original.includes("\t") && endings.every((ending) => ending === "\r\n")) {
    return edited.replace(/\r?\n/g, "\r\n");
  }
  const source = original.split(/\r\n?|\n/);
  const lines = edited.split(/\r\n?|\n/);
  const matches = matchOriginalLines(source, lines);
  return lines
    .map((line, i) => {
      const index = matches[i];
      const text = index === undefined ? line : restoreLine(source[index]!, line);
      if (i === lines.length - 1) return text;
      const ending = index === undefined ? undefined : endings[index];
      return text + (ending ?? endings[0] ?? "\n");
    })
    .join("");
}
