import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { GistExplorer } from "../src/explorer.ts";
import { GistClient, parseGistSummary } from "../src/gists.ts";
import { createViewState } from "../src/ui/view-state.ts";
import { showGistViewer } from "../src/ui/viewer.ts";
import { apiGist, fakeGh, methodOf } from "./fixtures.ts";

async function readingView() {
  const gist = apiGist("open", { files: { "a.txt": "a", "b.txt": "b" } });
  const gh = fakeGh(() => gist);
  const client = new GistClient(gh.run);
  const explorer = new GistExplorer(client);
  explorer.login = "me";
  explorer.owned = [parseGistSummary(gist), parseGistSummary(apiGist("other"))];
  const view = createViewState();
  view.reader.show("open");
  view.mode = "reading";
  explorer.detail("open");
  await new Promise((resolve) => setImmediate(resolve));

  const tui = { requestRender() {} };
  const keys = {
    matches: (data: string, key: string) => data === "\r" && key === "tui.select.confirm",
  };
  type Factory = (
    host: typeof tui,
    theme: object,
    bindings: typeof keys,
  ) => { handleInput(data: string): void };
  let component: ReturnType<Factory>;
  const ui = {
    custom(factory: Factory) {
      component = factory(tui, {}, keys);
    },
  };
  await showGistViewer({ ui } as unknown as ExtensionCommandContext, explorer, client, view);
  return {
    explorer,
    view,
    press: (data: string) => component.handleInput(data),
    writes: () => gh.calls.filter((call) => methodOf(call) !== "GET"),
  };
}

for (const key of ["x", "d"]) {
  test(`${key} requires y even when Enter is bound to confirm`, async () => {
    const { view, press, writes } = await readingView();
    press(key);
    const pending = view.confirm;
    assert.ok(pending);
    press("\r");
    assert.equal(view.confirm, pending);
    assert.equal(writes().length, 0);
    press("y");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.confirm, undefined);
    assert.deepEqual(writes().map(methodOf), [key === "x" ? "DELETE" : "PATCH"]);
  });
}

test("reading actions stay on the opened gist when it stops matching the search", async () => {
  const { explorer, view, press } = await readingView();
  explorer.setQuery("other");
  assert.equal(explorer.selected()?.id, "other");
  press("x");
  assert.equal(view.confirm?.gistId, "open");
});

test("unstarring the only reference to the open gist never targets the next star", async () => {
  const { explorer, view, press } = await readingView();
  explorer.starred = explorer.owned;
  explorer.owned = [];
  explorer.setFilter("starred");
  press("s");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(explorer.selected()?.id, "other");
  press("x");
  assert.equal(view.confirm, undefined);
});
