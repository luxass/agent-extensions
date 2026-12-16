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
    matches: (data: string, key: string) =>
      (data === "\r" && key === "tui.select.confirm") ||
      (data === "esc" && key === "tui.select.cancel"),
  };
  type Factory = (
    host: typeof tui,
    theme: object,
    bindings: typeof keys,
    done: () => void,
  ) => { handleInput(data: string): void };
  let component: ReturnType<Factory>;
  let closed = false;
  const ui = {
    custom(factory: Factory) {
      component = factory(tui, {}, keys, () => {
        closed = true;
      });
    },
  };
  await showGistViewer({ ui } as unknown as ExtensionCommandContext, explorer, client, view);
  return {
    explorer,
    view,
    closed: () => closed,
    press: (data: string) => component.handleInput(data),
    writes: () => gh.calls.filter((call) => methodOf(call) !== "GET"),
  };
}

async function reviewView(baseUpdatedAt: string) {
  const viewer = await readingView();
  viewer.view.mode = "review";
  viewer.view.review = {
    gistId: "open",
    filename: "a.txt",
    before: "a",
    after: "edited",
    baseUpdatedAt,
    conflict: false,
  };
  return viewer;
}

test("Enter cannot save a review, even after a conflict", async () => {
  const { view, press, writes } = await reviewView("2025-01-01T00:00:00Z");
  press("\r");
  assert.equal(view.busy, undefined);
  press("y");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.review?.conflict, true);
  press("\r");
  assert.equal(view.busy, undefined);
  assert.equal(writes().length, 0);
  press("y");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(writes().map(methodOf), ["PATCH"]);
  assert.equal(view.mode, "reading");
});

test("Esc during a save keeps the edit and subsequent conflict in the viewer", async () => {
  const { view, press, closed } = await reviewView("2025-01-01T00:00:00Z");
  press("y");
  assert.ok(view.busy);
  press("esc");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed(), false);
  assert.equal(view.review?.after, "edited");
  assert.equal(view.review?.conflict, true);
  assert.equal(view.notice?.kind, "error");
  assert.equal(view.busy, undefined);
});

test("copy and paste refuse partial files without closing the reader", async () => {
  const { explorer, view, press, closed } = await readingView();
  const file = explorer.loadedDetail("open")?.files[0];
  assert.ok(file);
  file.truncated = true;
  for (const key of ["c", "p"]) {
    press(key);
    assert.match(view.notice?.text ?? "", /only part of this file/);
    assert.equal(view.busy, undefined);
    assert.equal(closed(), false);
  }
});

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
