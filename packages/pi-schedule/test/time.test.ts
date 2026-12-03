import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  formatScheduleDue,
  formatScheduleDuration,
  formatScheduleTime,
  parseScheduleDuration,
  parseScheduleTime,
} from "../src/time.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 16:40 local time on 2026-12-03, so clock times work in any time zone. */
const NOW = new Date(2026, 11, 3, 16, 40, 0).getTime();

function localTime(day: number, hours: number, minutes: number): number {
  return new Date(2026, 11, day, hours, minutes, 0).getTime();
}

describe("parseScheduleDuration", () => {
  test("reads one unit", () => {
    assert.equal(parseScheduleDuration("90s"), 90 * SECOND);
    assert.equal(parseScheduleDuration("20m"), 20 * MINUTE);
    assert.equal(parseScheduleDuration("2h"), 2 * HOUR);
    assert.equal(parseScheduleDuration("2d"), 2 * DAY);
  });

  test("reads combined durations, with or without spaces", () => {
    assert.equal(parseScheduleDuration("1h30m"), 90 * MINUTE);
    assert.equal(parseScheduleDuration("1h 30m"), 90 * MINUTE);
    assert.equal(parseScheduleDuration("1d2h3m4s"), DAY + 2 * HOUR + 3 * MINUTE + 4 * SECOND);
  });

  test("reads unit words and ignores case and outer spaces", () => {
    assert.equal(parseScheduleDuration("30 minutes"), 30 * MINUTE);
    assert.equal(parseScheduleDuration("2 days"), 2 * DAY);
    assert.equal(parseScheduleDuration("2 hrs"), 2 * HOUR);
    assert.equal(parseScheduleDuration(" 10M "), 10 * MINUTE);
  });

  test("rejects anything that is not a positive whole duration", () => {
    for (const input of ["", "   ", "5", "m", "0m", "-5m", "1.5h", "1x", "1w", "in 5m", "5m!"]) {
      assert.equal(parseScheduleDuration(input), undefined, JSON.stringify(input));
    }
  });
});

describe("parseScheduleTime", () => {
  test("reads a clock time later today", () => {
    assert.equal(parseScheduleTime("18:00", NOW), localTime(3, 18, 0));
    assert.equal(parseScheduleTime("23:59", NOW), localTime(3, 23, 59));
  });

  test("moves a clock time that has passed, or is now, to tomorrow", () => {
    assert.equal(parseScheduleTime("09:00", NOW), localTime(4, 9, 0));
    assert.equal(parseScheduleTime("9:05", NOW), localTime(4, 9, 5));
    assert.equal(parseScheduleTime("16:40", NOW), localTime(4, 16, 40));
  });

  test("reads ISO dates and times as local time unless they name a zone", () => {
    assert.equal(parseScheduleTime("2026-12-24T09:00", NOW), localTime(24, 9, 0));
    assert.equal(parseScheduleTime("2026-12-24 09:00", NOW), localTime(24, 9, 0));
    assert.equal(parseScheduleTime("2026-12-24T09:00Z", NOW), Date.UTC(2026, 11, 24, 9, 0));
    assert.equal(parseScheduleTime("2026-12-24T09:00+01:00", NOW), Date.UTC(2026, 11, 24, 8, 0));
  });

  test("rejects other text", () => {
    for (const input of ["24:00", "12:60", "tomorrow", "2026-12-24", "18", "6pm", ""]) {
      assert.equal(parseScheduleTime(input, NOW), undefined, JSON.stringify(input));
    }
  });
});

describe("formatScheduleDuration", () => {
  test("rounds up by default, so a countdown never shows less than is left", () => {
    assert.equal(formatScheduleDuration(0), "0s");
    assert.equal(formatScheduleDuration(999), "1s");
    assert.equal(formatScheduleDuration(45 * SECOND), "45s");
    assert.equal(formatScheduleDuration(59 * SECOND + 1), "1m");
    assert.equal(formatScheduleDuration(61 * SECOND), "2m");
    assert.equal(formatScheduleDuration(HOUR), "1h");
    assert.equal(formatScheduleDuration(HOUR + MINUTE), "1h 1m");
    assert.equal(formatScheduleDuration(DAY), "1d");
    assert.equal(formatScheduleDuration(2 * DAY + 3 * HOUR), "2d 3h");
  });

  test("rounds down for time that has passed", () => {
    assert.equal(formatScheduleDuration(75 * SECOND, "down"), "1m");
    assert.equal(formatScheduleDuration(59 * SECOND + 999, "down"), "59s");
    assert.equal(formatScheduleDuration(HOUR + 90 * SECOND, "down"), "1h 1m");
  });

  test("shows no negative time", () => {
    assert.equal(formatScheduleDuration(-5 * SECOND), "0s");
  });
});

describe("formatScheduleTime and formatScheduleDue", () => {
  test("shows only the clock for today, and the date for other days", () => {
    assert.equal(formatScheduleTime(localTime(3, 18, 5), NOW), "18:05");
    assert.equal(formatScheduleTime(localTime(24, 9, 0), NOW), "2026-12-24 09:00");
  });

  test("adds the time left, or says due once the time has passed", () => {
    assert.equal(formatScheduleDue(localTime(3, 17, 0), NOW), "17:00 (in 20m)");
    assert.equal(formatScheduleDue(NOW, NOW), "due");
    assert.equal(formatScheduleDue(NOW - MINUTE, NOW), "due");
  });
});
