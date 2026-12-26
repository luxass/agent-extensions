import { expect, it } from "vitest";

import { codingMessages } from "../src/messages/coding.ts";
import { contextMessages } from "../src/messages/context.ts";
import { everydayMessages } from "../src/messages/everyday.ts";
import { memesMessages } from "../src/messages/memes.ts";
import { tokenMilestones } from "../src/messages/milestones.ts";
import { helloThere, starWarsMessages } from "../src/messages/star-wars.ts";
import { stories } from "../src/messages/stories.ts";
import { wizardMessages } from "../src/messages/wizard.ts";
import { createPicker } from "../src/picker.ts";
import { whimsicalSettings } from "../src/settings.ts";

const date = new Date(2026, 5, 1);
const defaults = whimsicalSettings({});
const ordinary = [...codingMessages, ...everydayMessages, ...memesMessages, ...wizardMessages];

it("plays every standalone line once per rotation with stories off", () => {
  const pick = createPicker({ ...defaults, stories: false, milestones: false }, () => 0.999);
  const expected = [...ordinary, ...starWarsMessages];
  const messages = Array.from({ length: expected.length }, () => pick({ date }));
  expect([...new Set(messages)].toSorted()).toStrictEqual(expected.toSorted());
  expect(expected).toContain(pick({ date }));
});

it("story lines stay together even when a milestone arrives", () => {
  const pick = createPicker(defaults, () => 0.999);

  expect(pick({ date })).toBe(helloThere[0]);
  expect(pick({ date, tokens: 500_000 })).toBe(helloThere[1]);
  expect(pick({ date, tokens: 500_000 })).toMatch(/Half a million/);
});

it("turning off Star Wars excludes standalone lines and the paired exchange but keeps other stories", () => {
  const pick = createPicker({ ...defaults, starWars: false, milestones: false }, () => 0.999);
  const expected = [...ordinary, ...stories.flat()];
  const messages = Array.from({ length: expected.length }, () => pick({ date }));
  expect(messages.toSorted()).toStrictEqual(expected.toSorted());
});

it("context bands use the current window rather than a fixed token count", () => {
  for (const [contextWindow, band] of [
    [1_000_000, 0],
    [100_000, 4],
    [80_000, 4],
  ] as const) {
    const pick = createPicker({ ...defaults, milestones: false }, () => 0);
    pick({ date });
    pick({ date });
    expect(contextMessages[band]!).toContain(pick({ date, tokens: 90_000, contextWindow }));
  }
});

it("disabling context messages still allows absolute milestones", () => {
  const pick = createPicker({ ...defaults, context: false }, () => 0);
  const turn = { date, tokens: 1_000_000, contextWindow: 1_000_000 };

  expect(pick(turn)).toMatch(/A million tokens/);
  const following = Array.from({ length: 5 }, () => pick(turn));
  expect(following.some((message) => contextMessages.flat().includes(message))).toBeFalsy();
});

it("a jump across thresholds announces only the highest and never replays it", () => {
  const pick = createPicker(defaults, () => 0);

  const milestones = tokenMilestones.map(([, message]) => message);
  expect(pick({ date, tokens: 760_000 })).toMatch(/750k/);
  expect(milestones).not.toContain(pick({ date, tokens: 20_000 }));
  expect(milestones).not.toContain(pick({ date, tokens: 760_000 }));
  expect(pick({ date, tokens: 900_000 })).toMatch(/900k/);
});

it("a long session gets one hourglass message", () => {
  const pick = createPicker(defaults, () => 0);
  pick({ date });
  const hourLater = new Date(date.getTime() + 3_600_000);

  expect(pick({ date: new Date(hourLater.getTime() - 1) })).not.toMatch(/hourglass/);
  expect(pick({ date: hourLater })).toMatch(/hourglass/);
  expect(pick({ date: hourLater })).not.toMatch(/hourglass/);
});
