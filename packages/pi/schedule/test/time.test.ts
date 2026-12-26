import { describe, expect, it } from "vitest";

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
  it("reads one unit", () => {
    expect(parseScheduleDuration("90s")).toBe(90 * SECOND);
    expect(parseScheduleDuration("20m")).toBe(20 * MINUTE);
    expect(parseScheduleDuration("2h")).toBe(2 * HOUR);
    expect(parseScheduleDuration("2d")).toBe(2 * DAY);
  });

  it("reads combined durations, with or without spaces", () => {
    expect(parseScheduleDuration("1h30m")).toBe(90 * MINUTE);
    expect(parseScheduleDuration("1h 30m")).toBe(90 * MINUTE);
    expect(parseScheduleDuration("1d2h3m4s")).toBe(DAY + 2 * HOUR + 3 * MINUTE + 4 * SECOND);
  });

  it("reads unit words and ignores case and outer spaces", () => {
    expect(parseScheduleDuration("30 minutes")).toBe(30 * MINUTE);
    expect(parseScheduleDuration("2 days")).toBe(2 * DAY);
    expect(parseScheduleDuration("2 hrs")).toBe(2 * HOUR);
    expect(parseScheduleDuration(" 10M ")).toBe(10 * MINUTE);
  });

  it("rejects anything that is not a positive whole duration", () => {
    for (const input of ["", "   ", "5", "m", "0m", "-5m", "1.5h", "1w", "in 5m", "5m!"]) {
      expect(parseScheduleDuration(input), JSON.stringify(input)).toBeUndefined();
    }
  });
});

describe("parseScheduleTime", () => {
  it("reads a clock time later today", () => {
    expect(parseScheduleTime("18:00", NOW)).toBe(localTime(3, 18, 0));
    expect(parseScheduleTime("23:59", NOW)).toBe(localTime(3, 23, 59));
  });

  it("moves a clock time that has passed, or is now, to tomorrow", () => {
    expect(parseScheduleTime("09:00", NOW)).toBe(localTime(4, 9, 0));
    expect(parseScheduleTime("9:05", NOW)).toBe(localTime(4, 9, 5));
    expect(parseScheduleTime("16:40", NOW)).toBe(localTime(4, 16, 40));
  });

  it("reads ISO dates and times as local time unless they name a zone", () => {
    expect(parseScheduleTime("2026-12-24T09:00", NOW)).toBe(localTime(24, 9, 0));
    expect(parseScheduleTime("2026-12-24 09:00", NOW)).toBe(localTime(24, 9, 0));
    expect(parseScheduleTime("2026-12-24T09:00Z", NOW)).toBe(Date.UTC(2026, 11, 24, 9, 0));
    expect(parseScheduleTime("2026-12-24T09:00+01:00", NOW)).toBe(Date.UTC(2026, 11, 24, 8, 0));
  });

  it("rejects other text", () => {
    for (const input of [
      "24:00",
      "12:60",
      "tomorrow",
      "2026-12-24",
      "2026-13-24T09:00",
      "18",
      "",
    ]) {
      expect(parseScheduleTime(input, NOW), JSON.stringify(input)).toBeUndefined();
    }
  });
});

describe("formatScheduleDuration", () => {
  it("rounds up partial seconds and minutes and formats whole hours and days", () => {
    expect(formatScheduleDuration(0)).toBe("0s");
    expect(formatScheduleDuration(999)).toBe("1s");
    expect(formatScheduleDuration(45 * SECOND)).toBe("45s");
    expect(formatScheduleDuration(59 * SECOND + 1)).toBe("1m");
    expect(formatScheduleDuration(61 * SECOND)).toBe("2m");
    expect(formatScheduleDuration(HOUR)).toBe("1h");
    expect(formatScheduleDuration(HOUR + MINUTE)).toBe("1h 1m");
    expect(formatScheduleDuration(DAY)).toBe("1d");
    expect(formatScheduleDuration(2 * DAY + 3 * HOUR)).toBe("2d 3h");
  });

  it("rounds down for time that has passed", () => {
    expect(formatScheduleDuration(75 * SECOND, "down")).toBe("1m");
    expect(formatScheduleDuration(59 * SECOND + 999, "down")).toBe("59s");
    expect(formatScheduleDuration(HOUR + 90 * SECOND, "down")).toBe("1h 1m");
  });

  it("shows no negative time", () => {
    expect(formatScheduleDuration(-5 * SECOND)).toBe("0s");
  });
});

describe("formatScheduleTime and formatScheduleDue", () => {
  it("shows only the clock for today, and the date for other days", () => {
    expect(formatScheduleTime(localTime(3, 18, 5), NOW)).toBe("18:05");
    expect(formatScheduleTime(localTime(24, 9, 0), NOW)).toBe("2026-12-24 09:00");
  });

  it("adds the time left, or says due once the time has passed", () => {
    expect(formatScheduleDue(localTime(3, 17, 0), NOW)).toBe("17:00 (in 20m)");
    expect(formatScheduleDue(NOW, NOW)).toBe("due");
    expect(formatScheduleDue(NOW - MINUTE, NOW)).toBe("due");
  });
});
