import assert from "node:assert/strict";
import { test } from "node:test";

import { greeting, seasonalMessages, timeMessages } from "../src/messages/calendar.ts";
import { createPicker } from "../src/picker.ts";
import { whimsicalSettings } from "../src/settings.ts";

const christmasDay = new Date(2026, 11, 25, 12);

function calendarPicker(whimsical = {}) {
  return createPicker(whimsicalSettings({ whimsical }), () => 0.25);
}

test("December greetings are neutral by default, including on Christmas Day", () => {
  const pick = calendarPicker();

  assert.equal(pick({ date: christmasDay }), "Happy holidays!");
  assert.notEqual(pick({ date: christmasDay }), "Happy holidays!");
  assert.equal(pick({ date: new Date(2026, 11, 26) }), "Happy holidays!");
});

test("Christmas greetings require an explicit boolean opt-in", () => {
  assert.equal(calendarPicker({ christmas: true })({ date: christmasDay }), "Merry Christmas!");
  assert.equal(calendarPicker({ christmas: "true" })({ date: christmasDay }), "Happy holidays!");
});

test("Christmas references stay out of the default seasonal pool", () => {
  const message = "Decorating the syntax tree...";

  assert.ok(!seasonalMessages(christmasDay, false).includes(message));
  assert.ok(seasonalMessages(christmasDay, true).includes(message));
});

test("turning holidays off overrides Christmas but keeps local time messages", () => {
  const pick = calendarPicker({ holidays: false, christmas: true });
  const turns = Array.from({ length: 3 }, () => pick({ date: christmasDay }));

  assert.ok(!turns.includes("Merry Christmas!"));
  assert.ok(timeMessages(christmasDay).includes(turns[2]!));
});

test("time of day can be disabled independently of holidays", () => {
  const pick = calendarPicker({ timeOfDay: false });
  const date = new Date(2026, 2, 14, 12);
  const turns = Array.from({ length: 3 }, () => pick({ date }));

  assert.match(turns[0]!, /Happy Pi Day/);
  assert.ok(!turns.some((message) => timeMessages(date).includes(message)));
});

test("Programmer's Day falls on day 256 in leap years and common years", () => {
  assert.match(greeting(new Date(2028, 8, 12), false, true)!, /256/);
  assert.match(greeting(new Date(2027, 8, 13), false, true)!, /256/);
  assert.equal(greeting(new Date(2027, 8, 12), false, true), undefined);
});

test("the Star Wars switch also controls May the fourth", () => {
  const date = new Date(2026, 4, 4);

  assert.match(calendarPicker()({ date }), /May the fourth/);
  assert.doesNotMatch(calendarPicker({ starWars: false })({ date }), /May the fourth/);
});
