import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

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
  test("shows more decimals for smaller amounts", () => {
    assert.equal(money(0), "$0");
    assert.equal(money(0.00005), "<$0.0001");
    assert.equal(money(0.0042), "$0.0042");
    assert.equal(money(0.123), "$0.123");
    assert.equal(money(12.5), "$12.50");
    assert.equal(money(1234.6), "$1,235");
  });
});

describe("tokens", () => {
  test("shortens thousands and millions and drops trailing zeros", () => {
    assert.equal(tokens(999), "999");
    assert.equal(tokens(1000), "1k");
    assert.equal(tokens(1500), "1.5k");
    assert.equal(tokens(12_345), "12.3k");
    assert.equal(tokens(1_000_000), "1M");
    assert.equal(tokens(2_500_000), "2.5M");
    assert.equal(tokens(1_230_000), "1.23M");
  });
});

describe("percent", () => {
  test("shows one decimal below 10% and a dash when there is no value", () => {
    assert.equal(percent(undefined), "–");
    assert.equal(percent(Number.NaN), "–");
    assert.equal(percent(0), "0%");
    assert.equal(percent(0.042), "4.2%");
    assert.equal(percent(0.5), "50%");
    assert.equal(percent(0.999), "100%");
  });
});

describe("duration and clock", () => {
  test("shows the two largest units", () => {
    assert.equal(duration(45_000), "45s");
    assert.equal(duration(59_600), "1m 0s");
    assert.equal(duration(125_000), "2m 5s");
    assert.equal(duration(3_725_000), "1h 2m");
    assert.equal(duration(90_000_000), "1d 1h");
  });

  test("shows local time of day, or dashes for a missing time", () => {
    assert.equal(clock(0), "--:--");
    assert.equal(clock(new Date(2026, 11, 3, 9, 5).getTime()), "09:05");
  });
});

describe("bar and sparkline", () => {
  test("draws bars in eighths of a cell and clamps the fraction", () => {
    assert.equal(bar(0.5, 10), "█████");
    assert.equal(bar(0.55, 10), "█████▌");
    assert.equal(bar(2, 4), "████");
    assert.equal(bar(-1, 4), "");
    assert.equal(bar(Number.NaN, 4), "");
    assert.equal(bar(0.5, 0), "");
  });

  test("scales a sparkline to its peak and groups values into the width", () => {
    assert.equal(sparkline([], 4), "");
    assert.equal(sparkline([0, 0, 0], 3), "▁▁▁");
    assert.equal(sparkline([1, 2, 3, 4], 4), "▃▅▇█");
    assert.equal(sparkline([1, 1, 1, 1], 2), "██");
  });
});

describe("fit, plural, and table", () => {
  test("pads or cuts text to exactly the width", () => {
    assert.equal(fit("abc", 5), "abc  ");
    assert.equal(fit("abc", 5, "right"), "  abc");
    assert.equal(stripTerminalSequences(fit("abcdef", 4)), "abc…");
    assert.equal(visibleWidth(fit("abcdef", 4)), 4);
    assert.equal(fit("abc", 0), "");
  });

  test("uses the plural for every count but one", () => {
    assert.equal(plural(0, "call"), "0 calls");
    assert.equal(plural(1, "call"), "1 call");
    assert.equal(plural(2, "call"), "2 calls");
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
      assert.equal(visibleWidth(line), width);
      return stripTerminalSequences(line);
    });
  }

  test("gives the flexible column the width that is left", () => {
    assert.deepEqual(text(30), [
      "Model              Cost  Calls",
      "claude-opus-5-5   $1.23     12",
    ]);
  });

  test("drops optional columns and cuts the flexible column when narrow", () => {
    assert.deepEqual(text(20), ["Model           Cost", "claude-opus…   $1.23"]);
  });

  test("formats one row at a time exactly like the whole table", () => {
    const more: Row[] = [...rows, { model: "gpt-mini", cost: "$0.01", calls: "3" }];
    for (const width of [20, 30, 60]) {
      const whole = table(columns, more, width);
      const layout = tableLayout(columns, width);
      assert.equal(layout.header, whole.header);
      assert.deepEqual(more.map(layout.line), whole.lines);
    }
  });
});
