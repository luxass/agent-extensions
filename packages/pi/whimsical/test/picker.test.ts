import { expect, it } from "vitest";

import { contextMessages } from "../src/messages/context.ts";
import { helloThere, starWarsMessages } from "../src/messages/star-wars.ts";
import { stories } from "../src/messages/stories.ts";
import { createPicker } from "../src/picker.ts";
import { createRotation } from "../src/rotation.ts";
import { whimsicalSettings } from "../src/settings.ts";

const date = new Date(2026, 5, 1);
const defaults = whimsicalSettings({});

it("the ordinary rotation exhausts every entry before repeating", () => {
  const rotation = createRotation({ ...defaults, stories: false }, () => 0);
  const first = rotation.next();
  const seen = new Set([first]);

  for (let i = 0; i < 200; i++) {
    const message = rotation.next();
    if (message === first) break;
    expect(seen.has(message)).toBeFalsy();
    seen.add(message);
  }

  expect(seen.size > 60 && seen.size < 200).toBeTruthy();
  expect(starWarsMessages.every((message) => seen.has(message))).toBeTruthy();
});

it("story lines stay together even when a milestone arrives", () => {
  const pick = createPicker(defaults, () => 0.999);

  expect(pick({ date })).toBe(helloThere[0]);
  expect(pick({ date, tokens: 500_000 })).toBe(helloThere[1]);
  expect(pick({ date, tokens: 500_000 })).toMatch(/Half a million/);
});

it("stories can be disabled without losing individual Star Wars lines", () => {
  const pick = createPicker({ ...defaults, stories: false }, () => 0.999);

  expect(starWarsMessages).toContain(pick({ date }));
});

it("turning off Star Wars excludes both standalone lines and the paired exchange", () => {
  const pick = createPicker({ ...defaults, starWars: false }, () => 0.999);
  const excluded = new Set([...starWarsMessages, ...helloThere]);

  const messages = Array.from({ length: 150 }, () => pick({ date }));

  expect(messages.some((message) => excluded.has(message))).toBeFalsy();
  expect(messages.some((message) => stories.flat().includes(message))).toBeTruthy();
});

function thirdTurn(contextWindow: number) {
  const pick = createPicker({ ...defaults, milestones: false }, () => 0);
  pick({ date });
  pick({ date });
  return pick({ date, tokens: 90_000, contextWindow });
}

it("context bands use the current window rather than a fixed token count", () => {
  expect(contextMessages[0]!).toContain(thirdTurn(1_000_000));
  expect(contextMessages[4]!).toContain(thirdTurn(100_000));
  expect(contextMessages[4]!).toContain(thirdTurn(80_000));
});

it("disabling context messages still allows absolute milestones", () => {
  const pick = createPicker({ ...defaults, context: false }, () => 0);
  const turn = { date, tokens: 1_000_000, contextWindow: 1_000_000 };

  expect(pick(turn)).toMatch(/million/);
  const following = Array.from({ length: 5 }, () => pick(turn));
  expect(following.some((message) => contextMessages.flat().includes(message))).toBeFalsy();
});

it("a jump across thresholds announces only the highest and never replays it", () => {
  const pick = createPicker(defaults, () => 0);

  expect(pick({ date, tokens: 760_000 })).toMatch(/750k/);
  expect(pick({ date, tokens: 20_000 })).not.toMatch(/Ten thousand/);
  expect(pick({ date, tokens: 760_000 })).not.toMatch(/750k/);
  expect(pick({ date, tokens: 900_000 })).toMatch(/900k/);
});

it("a long session gets one hourglass message", () => {
  const pick = createPicker(defaults, () => 0);
  pick({ date });
  const hourLater = new Date(date.getTime() + 3_600_000);

  expect(pick({ date: hourLater })).toMatch(/hourglass/);
  expect(pick({ date: hourLater })).not.toMatch(/hourglass/);
});

it("turn milestones count across agent runs in the same session", () => {
  const pick = createPicker(defaults, () => 0);
  for (let i = 1; i < 42; i++) pick({ date });

  expect(pick({ date })).toMatch(/answer to life/);
});
