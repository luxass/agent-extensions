import { setImmediate } from "node:timers/promises";

import { expect, it } from "vitest";

import { readingView, reviewView } from "./viewer-fixture.ts";

it("Enter cannot save a review, even after a conflict", async () => {
  const { view, press, writes } = await reviewView();
  press("\r");
  expect(view.busy).toBeUndefined();
  press("y");
  await setImmediate();
  expect(view.review?.conflict).toBe(true);
  press("\r");
  expect(view.busy).toBeUndefined();
  expect(writes()).toHaveLength(0);
  press("y");
  await setImmediate();
  expect(writes()).toStrictEqual(["PATCH"]);
  expect(view.mode).toBe("reading");
});

it("Esc during a save keeps the edit and subsequent conflict in the viewer", async () => {
  const { view, press, closed } = await reviewView();
  press("y");
  expect(view.busy).toBeTruthy();
  press("esc");
  await setImmediate();
  expect(closed()).toBe(false);
  expect(view.review?.after).toBe("edited");
  expect(view.review?.conflict).toBe(true);
  expect(view.notice?.kind).toBe("error");
  expect(view.busy).toBeUndefined();
});

it("copy and paste refuse partial files without closing the reader", async () => {
  const { explorer, view, press, closed, editor } = await readingView();
  const file = explorer.loadedDetail("open")?.files[0];
  if (!file) expect.fail("Missing file");
  file.truncated = true;
  for (const key of ["c", "p"]) {
    press(key);
    expect(editor.pastes, key).toStrictEqual([]);
    expect(view.notice?.text, key).toMatch(/only part of this file/);
    expect(view.busy, key).toBeUndefined();
    expect(closed(), key).toBe(false);
  }
});

it.each([
  ["x", "DELETE"],
  ["d", "PATCH"],
])("%s requires y even when Enter is bound to confirm", async (key, method) => {
  const { view, press, writes } = await readingView();
  press(key);
  const pending = view.confirm;
  expect(pending).toBeDefined();
  press("\r");
  expect(view.confirm).toBe(pending);
  expect(writes()).toHaveLength(0);
  press("y");
  await setImmediate();
  expect(view.confirm).toBeUndefined();
  expect(writes()).toStrictEqual([method]);
});

it("reading actions stay on the opened gist when it stops matching the search", async () => {
  const { explorer, view, press } = await readingView();
  explorer.setQuery("other");
  expect(explorer.selected()?.id).toBe("other");
  press("x");
  expect(view.confirm?.gistId).toBe("open");
});

it("unstarring the only reference to the open gist never targets the next star", async () => {
  const { explorer, view, press } = await readingView();
  explorer.starred = explorer.owned;
  explorer.owned = [];
  explorer.setFilter("starred");
  press("s");
  await setImmediate();
  expect(explorer.selected()?.id).toBe("other");
  press("x");
  expect(view.confirm).toBeUndefined();
});
