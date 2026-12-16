import assert from "node:assert/strict";
import { test } from "node:test";
import { deserialize } from "node:v8";

import { rememberChart } from "../src/history.ts";

test("retain only the ten newest renders, including repeated specifications", () => {
  const history: Buffer[] = [];
  for (let i = 0; i < 100; i++) rememberChart(history, { title: String(i) });
  rememberChart(history, { title: "99" });
  assert.equal(history.length, 10);
  assert.deepEqual(deserialize(history[0]!), { title: "99" });
  assert.deepEqual(deserialize(history[1]!), { title: "99" });
  assert.deepEqual(deserialize(history[9]!), { title: "91" });
});

test("the byte limit drops oldest charts first and skips an oversized chart without eviction", () => {
  const history: Buffer[] = [];
  const mb = 1024 * 1024;
  const title = "x".repeat(3 * mb);
  for (const prefix of ["a", "b", "c"]) rememberChart(history, { title: prefix + title });
  assert.equal(history.length, 2);
  assert.deepEqual(deserialize(history[1]!), { title: "b" + title });
  const retained = history.slice();
  assert.equal(rememberChart(history, { title: "z".repeat(8 * mb) }), false);
  assert.deepEqual(history, retained);
});
