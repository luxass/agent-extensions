import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import {
  bar,
  clock,
  duration,
  fit,
  money,
  percent,
  plural,
  sparkline,
  table,
  tableLayout,
  tokens,
  type Column,
} from "../src/format.ts";

describe("money", () => {
  it("shows more decimals for smaller amounts", () => {
    expect(money(0)).toBe("$0");
    expect(money(0.00005)).toBe("<$0.0001");
    expect(money(0.0042)).toBe("$0.0042");
    expect(money(0.123)).toBe("$0.123");
    expect(money(12.5)).toBe("$12.50");
    expect(money(1234.6)).toBe("$1,235");
  });
});

describe("tokens", () => {
  it("shortens thousands and millions and drops trailing zeros", () => {
    expect(tokens(999)).toBe("999");
    expect(tokens(1000)).toBe("1k");
    expect(tokens(1500)).toBe("1.5k");
    expect(tokens(12_345)).toBe("12.3k");
    expect(tokens(1_000_000)).toBe("1M");
    expect(tokens(2_500_000)).toBe("2.5M");
    expect(tokens(1_230_000)).toBe("1.23M");
  });
});

describe("percent", () => {
  it("shows one decimal below 10% and a dash when there is no value", () => {
    expect(percent(undefined)).toBe("–");
    expect(percent(Number.NaN)).toBe("–");
    expect(percent(0)).toBe("0%");
    expect(percent(0.042)).toBe("4.2%");
    expect(percent(0.5)).toBe("50%");
    expect(percent(0.999)).toBe("100%");
  });
});

describe("duration and clock", () => {
  it("shows the two largest units", () => {
    expect(duration(45_000)).toBe("45s");
    expect(duration(59_600)).toBe("1m 0s");
    expect(duration(125_000)).toBe("2m 5s");
    expect(duration(3_725_000)).toBe("1h 2m");
    expect(duration(90_000_000)).toBe("1d 1h");
  });

  it("shows local time of day, or dashes for a missing time", () => {
    expect(clock(0)).toBe("--:--");
    expect(clock(new Date(2026, 11, 3, 9, 5).getTime())).toBe("09:05");
  });
});

describe("bar and sparkline", () => {
  it("draws bars in eighths of a cell and clamps the fraction", () => {
    expect(bar(0.5, 10)).toBe("█████");
    expect(bar(0.55, 10)).toBe("█████▌");
    expect(bar(2, 4)).toBe("████");
    expect(bar(-1, 4)).toBe("");
    expect(bar(Number.NaN, 4)).toBe("");
    expect(bar(0.5, 0)).toBe("");
  });

  it("scales a sparkline to its peak and groups values into the width", () => {
    expect(sparkline([], 4)).toBe("");
    expect(sparkline([0, 0, 0], 3)).toBe("▁▁▁");
    expect(sparkline([1, 2, 3, 4], 4)).toBe("▃▅▇█");
    expect(sparkline([1, 1, 1, 1], 2)).toBe("██");
  });
});

describe("fit, plural, and table", () => {
  it("pads or cuts text to exactly the width", () => {
    expect(fit("abc", 5)).toBe("abc  ");
    expect(fit("abc", 5, "right")).toBe("  abc");
    expect(stripTerminalSequences(fit("abcdef", 4))).toBe("abc…");
    expect(visibleWidth(fit("abcdef", 4))).toBe(4);
    expect(fit("abc", 0)).toBe("");
  });

  it("uses the plural for every count but one", () => {
    expect(plural(0, "call")).toBe("0 calls");
    expect(plural(1, "call")).toBe("1 call");
    expect(plural(2, "call")).toBe("2 calls");
  });

  interface Row {
    model: string;
    cost: string;
    calls: string;
  }

  const columns: Column<Row>[] = [
    { header: "Model", cell: (row) => row.model },
    { header: "Cost", width: 6, align: "right", cell: (row) => row.cost },
    { header: "Calls", width: 5, align: "right", optional: true, cell: (row) => row.calls },
  ];
  const rows: Row[] = [{ model: "claude-opus-5-5", cost: "$1.23", calls: "12" }];

  /** The visible text of each line. Every line must fill the table's width exactly. */
  function text(width: number): string[] {
    const { header, lines } = table(columns, rows, width);
    return [header, ...lines].map((line) => {
      expect(visibleWidth(line)).toBe(width);
      return stripTerminalSequences(line);
    });
  }

  it("gives the flexible column the width that is left", () => {
    expect(text(30)).toStrictEqual([
      "Model              Cost  Calls",
      "claude-opus-5-5   $1.23     12",
    ]);
  });

  it("drops optional columns and cuts the flexible column when narrow", () => {
    expect(text(20)).toStrictEqual(["Model           Cost", "claude-opus…   $1.23"]);
  });

  it("formats one row at a time exactly like the whole table", () => {
    const more: Row[] = [...rows, { model: "gpt-mini", cost: "$0.01", calls: "3" }];
    for (const width of [20, 30, 60]) {
      const whole = table(columns, more, width);
      const layout = tableLayout(columns, width);
      expect(layout.header).toBe(whole.header);
      expect(more.map(layout.line)).toStrictEqual(whole.lines);
    }
  });
});
