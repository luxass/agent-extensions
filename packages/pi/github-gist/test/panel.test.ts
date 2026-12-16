import assert from "node:assert/strict";
import { test } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { GistExplorer } from "../src/explorer.ts";
import { GistClient, parseGistSummary } from "../src/gists.ts";
import { createPreviewLoader, statusLine } from "../src/ui/panel.ts";
import { createViewState } from "../src/ui/view-state.ts";
import { apiGist, fakeGh, pathOf } from "./fixtures.ts";

const theme = { fg: (_color: string, text: string) => text } as Theme;

test("only a settled preview loads, and reopening a cached preview is immediate", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gh = fakeGh(() => apiGist("last"));
  const previews = createPreviewLoader(new GistExplorer(new GistClient(gh.run)));
  for (const id of ["first", "second", "last"]) {
    assert.equal(previews.preview(id), undefined);
    t.mock.timers.tick(80);
  }
  assert.equal(gh.calls.length, 0);
  previews.preview("last");
  t.mock.timers.tick(40);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(gh.calls.map(pathOf), ["/gists/last"]);
  previews.preview("another");
  assert.equal(previews.preview("last")?.state, "loaded");
  previews.preview("cancelled");
  previews.cancel();
  t.mock.timers.tick(500);
  assert.equal(gh.calls.length, 1);
});

test("a failed reload leaves the list visible and shows the reason in the panel", async () => {
  const gh = fakeGh(() => {
    throw new Error("offline");
  });
  const explorer = new GistExplorer(new GistClient(gh.run));
  explorer.owned = [parseGistSummary(apiGist("cached"))];
  const view = createViewState();
  await explorer.load();
  assert.equal(explorer.selected()?.id, "cached");
  assert.match(statusLine(theme, explorer, view, 80) ?? "", /Reload failed: offline/);
  view.mode = "reading";
  assert.equal(statusLine(theme, explorer, view, 80), undefined);
});
