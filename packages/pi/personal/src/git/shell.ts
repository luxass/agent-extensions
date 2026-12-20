export interface ShellWord {
  value: string;
  start: number;
}

/**
 * Split simple Bash commands without evaluating them. Keep source offsets so
 * editor defaults can be inserted without rebuilding quoted arguments.
 * Leave substitutions and here-documents to the conservative policy check.
 */
export function shellCommands(source: string): ShellWord[][] | undefined {
  const commands: ShellWord[][] = [];
  let words: ShellWord[] = [];
  let start = -1;
  let value = "";
  let quote = "";

  function finishWord() {
    if (start < 0) return;
    words.push({ value, start });
    start = -1;
    value = "";
  }

  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    const next = source[i + 1];
    if (!quote && char === "#" && start < 0) {
      const newline = source.indexOf("\n", i);
      if (newline < 0) break;
      i = newline - 1;
      continue;
    }
    if (!quote && /[ \t\n;&|()]/.test(char)) {
      finishWord();
      if (words.length && !/[ \t]/.test(char)) {
        commands.push(words);
        words = [];
      }
      continue;
    }
    if (!quote && char === "<" && next === "<") return undefined;
    if (!quote && (char === "<" || char === ">")) {
      finishWord();
      continue;
    }
    if (quote !== "'") {
      if (char === "`" || (char === "$" && next === "(")) return undefined;
      if (char === "\\" && next === "\n") {
        i++;
        continue;
      }
    }
    if (start < 0) start = i;
    if (char === quote) {
      quote = "";
    } else if (!quote && (char === "'" || char === '"')) {
      quote = char;
    } else if (
      char === "\\" &&
      quote !== "'" &&
      next !== undefined &&
      (!quote || /[$`"\\]/.test(next))
    ) {
      value += next;
      i++;
    } else {
      value += char;
    }
  }
  if (quote) return undefined;
  finishWord();
  if (words.length) commands.push(words);
  return commands;
}
