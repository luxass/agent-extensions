import assert from "node:assert/strict";
import { test } from "node:test";

import { parseGistSummary } from "../src/gists.ts";
import { apiGist, fakeGh, pathOf } from "./fixtures.ts";
import { mountGistViewer } from "./viewer-fixture.ts";

test("the panel fetches only the settled selection and reuses cached previews", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gh = fakeGh(() => apiGist("last", { files: { "demo.txt": "preview content" } }));
  const { explorer, render, dispose } = await mountGistViewer(gh);
  const ids = ["first", "second", "last"];
  explorer.owned = ids.map((id) => parseGistSummary(apiGist(id)));
  for (const id of ids) {
    explorer.select(id);
    assert.match(render(), /Loading files/);
    t.mock.timers.tick(80);
  }
  assert.equal(gh.calls.length, 0);
  render();
  t.mock.timers.tick(40);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(gh.calls.map(pathOf), ["/gists/last"]);
  explorer.select("first");
  render();
  explorer.select("last");
  assert.match(render(), /preview content/);
  explorer.select("second");
  render();
  dispose();
  t.mock.timers.tick(500);
  assert.equal(gh.calls.length, 1);
});

test("a failed reload leaves the list visible and shows the reason in the panel", async () => {
  const gh = fakeGh(() => {
    throw new Error("offline");
  });
  const { explorer, render, dispose } = await mountGistViewer(gh);
  explorer.owned = [parseGistSummary(apiGist("cached"))];
  await explorer.load();
  const panel = render();
  dispose();
  assert.match(panel, /Gist cached/);
  assert.match(panel, /Reload failed: offline/);
});
