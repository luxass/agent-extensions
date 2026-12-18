export interface TestThresholds {
  prepare: number;
  apply: number;
}

function parseTokens(value: string, contextWindow: number) {
  const match = /^(\d+(?:\.\d+)?)(k|%)?$/i.exec(value);
  if (!match) return Number.NaN;
  const scale = match[2] === "%" ? contextWindow / 100 : match[2] ? 1000 : 1;
  return Math.round(Number(match[1]) * scale);
}

export function parseThresholds(
  args: string[],
  contextWindow: number,
  limit: number,
): TestThresholds | undefined {
  if (args.length !== 2) return undefined;
  const prepare = parseTokens(args[0] ?? "", contextWindow);
  const apply = parseTokens(args[1] ?? "", contextWindow);
  if (!(prepare > 0 && prepare < apply && apply <= limit)) return undefined;
  return { prepare, apply };
}
