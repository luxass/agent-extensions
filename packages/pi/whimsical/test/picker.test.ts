import assert from "node:assert/strict";
import { test } from "node:test";

import { contextMessages } from "../src/messages/context.ts";
import { helloThere, starWarsMessages } from "../src/messages/star-wars.ts";
import { stories } from "../src/messages/stories.ts";
import { createPicker } from "../src/picker.ts";
import { createRotation } from "../src/rotation.ts";
import { whimsicalSettings } from "../src/settings.ts";

const date = new Date(2026, 5, 1);
const defaults = whimsicalSettings({});

test("the ordinary rotation exhausts every entry before repeating", () => {
  const rotation = createRotation({ ...defaults, stories: false }, () => 0);
  const first = rotation.next();
  const seen = new Set([first]);

  for (let i = 0; i < 200; i++) {
    const message = rotation.next();
    if (message === first) break;
    assert.ok(!seen.has(message));
    seen.add(message);
  }

  assert.ok(seen.size > 60 && seen.size < 200);
  assert.ok(starWarsMessages.every((message) => seen.has(message)));
});

test("story lines stay together even when a milestone arrives", () => {
  const pick = createPicker(defaults, () => 0.999);

  assert.equal(pick({ date }), helloThere[0]);
  assert.equal(pick({ date, tokens: 500_000 }), helloThere[1]);
  assert.match(pick({ date, tokens: 500_000 }), /Half a million/);
});

test("stories can be disabled without losing individual Star Wars lines", () => {
  const pick = createPicker({ ...defaults, stories: false }, () => 0.999);

  assert.ok(starWarsMessages.includes(pick({ date })));
});

test("turning off Star Wars excludes both standalone lines and the paired exchange", () => {
  const pick = createPicker({ ...defaults, starWars: false }, () => 0.999);
  const excluded = new Set([...starWarsMessages, ...helloThere]);

  const messages = Array.from({ length: 150 }, () => pick({ date }));

  assert.ok(!messages.some((message) => excluded.has(message)));
  assert.ok(messages.some((message) => stories.flat().includes(message)));
});

function thirdTurn(contextWindow: number) {
  const pick = createPicker({ ...defaults, milestones: false }, () => 0);
  pick({ date });
  pick({ date });
  return pick({ date, tokens: 90_000, contextWindow });
}

test("context bands use the current window rather than a fixed token count", () => {
  assert.ok(contextMessages[0]!.includes(thirdTurn(1_000_000)));
  assert.ok(contextMessages[4]!.includes(thirdTurn(100_000)));
  assert.ok(contextMessages[4]!.includes(thirdTurn(80_000)));
});

test("disabling context messages still allows absolute milestones", () => {
  const pick = createPicker({ ...defaults, context: false }, () => 0);
  const turn = { date, tokens: 1_000_000, contextWindow: 1_000_000 };

  assert.match(pick(turn), /million/);
  const following = Array.from({ length: 5 }, () => pick(turn));
  assert.ok(!following.some((message) => contextMessages.flat().includes(message)));
});

test("a jump across thresholds announces only the highest and never replays it", () => {
  const pick = createPicker(defaults, () => 0);

  assert.match(pick({ date, tokens: 760_000 }), /750k/);
  assert.doesNotMatch(pick({ date, tokens: 20_000 }), /Ten thousand/);
  assert.doesNotMatch(pick({ date, tokens: 760_000 }), /750k/);
  assert.match(pick({ date, tokens: 900_000 }), /900k/);
});

test("a long session gets one hourglass message", () => {
  const pick = createPicker(defaults, () => 0);
  pick({ date });
  const hourLater = new Date(date.getTime() + 3_600_000);

  assert.match(pick({ date: hourLater }), /hourglass/);
  assert.doesNotMatch(pick({ date: hourLater }), /hourglass/);
});

test("turn milestones count across agent runs in the same session", () => {
  const pick = createPicker(defaults, () => 0);
  for (let i = 1; i < 42; i++) pick({ date });

  assert.match(pick({ date }), /answer to life/);
});
