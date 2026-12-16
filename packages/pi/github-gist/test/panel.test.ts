import assert from "node:assert/strict";
import { test } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { GistExplorer } from "../src/explorer.ts";
import { GistClient, parseGistSummary } from "../src/gists.ts";
import { statusLine } from "../src/ui/panel.ts";
import { createViewState } from "../src/ui/view-state.ts";
import { apiGist, fakeGh } from "./fixtures.ts";

const theme = { fg: (_color: string, text: string) => text } as Theme;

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
