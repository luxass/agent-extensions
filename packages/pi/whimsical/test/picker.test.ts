import assert from "node:assert/strict";
import { test } from "node:test";

import { starWarsMessages } from "../src/messages/star-wars.ts";
import { createRotation } from "../src/rotation.ts";
import { whimsicalSettings } from "../src/settings.ts";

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
