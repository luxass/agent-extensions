import { expect, it } from "vitest";

import { methodOf } from "./fixtures.ts";
import { readingView, reviewView } from "./viewer-fixture.ts";

it("Enter cannot save a review, even after a conflict", async () => {
  const { view, press, writes } = await reviewView("2025-01-01T00:00:00Z");
  press("\r");
  expect(view.busy).toBeUndefined();
  press("y");
  await new Promise((resolve) => setImmediate(resolve));
  expect(view.review?.conflict).toBe(true);
  press("\r");
  expect(view.busy).toBeUndefined();
  expect(writes()).toHaveLength(0);
  press("y");
  await new Promise((resolve) => setImmediate(resolve));
  expect(writes().map(methodOf)).toStrictEqual(["PATCH"]);
  expect(view.mode).toBe("reading");
});

it("Esc during a save keeps the edit and subsequent conflict in the viewer", async () => {
  const { view, press, closed } = await reviewView("2025-01-01T00:00:00Z");
  press("y");
  expect(view.busy).toBeTruthy();
  press("esc");
  await new Promise((resolve) => setImmediate(resolve));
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
    expect(editor.pastes).toStrictEqual([]);
    expect(view.notice?.text ?? "").toMatch(/only part of this file/);
    expect(view.busy).toBeUndefined();
    expect(closed()).toBe(false);
  }
});

for (const key of ["x", "d"]) {
  it(`${key} requires y even when Enter is bound to confirm`, async () => {
    const { view, press, writes } = await readingView();
    press(key);
    const pending = view.confirm;
    if (!pending) expect.fail("Missing pending");
    press("\r");
    expect(view.confirm).toBe(pending);
    expect(writes()).toHaveLength(0);
    press("y");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.confirm).toBeUndefined();
    expect(writes().map(methodOf)).toStrictEqual([key === "x" ? "DELETE" : "PATCH"]);
  });
}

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
  await new Promise((resolve) => setImmediate(resolve));
  expect(explorer.selected()?.id).toBe("other");
  press("x");
  expect(view.confirm).toBeUndefined();
});
