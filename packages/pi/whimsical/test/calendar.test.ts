import { expect, it } from "vitest";

import { greeting, seasonalMessages, timeMessages } from "../src/messages/calendar.ts";
import { createPicker } from "../src/picker.ts";
import { whimsicalSettings } from "../src/settings.ts";

const christmasDay = new Date(2026, 11, 25, 12);

function calendarPicker(whimsical = {}) {
  return createPicker(whimsicalSettings({ whimsical }), () => 0.25);
}

it("December greetings are neutral by default, including on Christmas Day", () => {
  const pick = calendarPicker();

  expect(pick({ date: christmasDay })).toBe("Happy holidays!");
  expect(pick({ date: christmasDay })).not.toBe("Happy holidays!");
  expect(pick({ date: new Date(2026, 11, 26) })).toBe("Happy holidays!");
});

it("Christmas greetings require an explicit boolean opt-in", () => {
  expect(calendarPicker({ christmas: true })({ date: christmasDay })).toBe("Merry Christmas!");
  expect(calendarPicker({ christmas: "true" })({ date: christmasDay })).toBe("Happy holidays!");
});

it("Christmas references stay out of the default seasonal pool", () => {
  const message = "Decorating the syntax tree...";

  expect(seasonalMessages(christmasDay, false).includes(message)).toBeFalsy();
  expect(seasonalMessages(christmasDay, true)).toContain(message);
});

it("turning holidays off overrides Christmas but keeps local time messages", () => {
  const pick = calendarPicker({ holidays: false, christmas: true });
  const turns = Array.from({ length: 3 }, () => pick({ date: christmasDay }));

  expect(turns.includes("Merry Christmas!")).toBeFalsy();
  expect(timeMessages(christmasDay)).toContain(turns[2]!);
});

it("time of day can be disabled independently of holidays", () => {
  const date = new Date(2026, 2, 14, 12);
  for (const timeOfDay of [true, false]) {
    const pick = calendarPicker({ timeOfDay, stories: false });
    expect(pick({ date })).toMatch(/Happy Pi Day/);
    // Two ordinary turns must pass before a time message is eligible.
    pick({ date });
    pick({ date });
    expect(timeMessages(date).includes(pick({ date }))).toBe(timeOfDay);
  }
});

it("Programmer's Day falls on day 256 in leap years and common years", () => {
  expect(greeting(new Date(2028, 8, 12), false, true)!).toMatch(/256/);
  expect(greeting(new Date(2027, 8, 13), false, true)!).toMatch(/256/);
  expect(greeting(new Date(2027, 8, 12), false, true)).toBeUndefined();
});

it("the Star Wars switch also controls May the fourth", () => {
  const date = new Date(2026, 4, 4);

  expect(calendarPicker()({ date })).toMatch(/May the fourth/);
  expect(calendarPicker({ starWars: false })({ date })).not.toMatch(/May the fourth/);
});
