import { setImmediate } from "node:timers/promises";

import { afterEach, expect, it, vi } from "vitest";

import { parseGistSummary } from "../src/gists.ts";
import { apiGist, fakeGh } from "./fixtures.ts";
import { mountGistViewer } from "./viewer-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("the panel fetches only the settled selection and reuses cached previews", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const gh = fakeGh(() => apiGist("last", { files: { "demo.txt": "preview content" } }));
  const { explorer, render, dispose } = await mountGistViewer(gh);
  const ids = ["first", "second", "last"];
  explorer.owned = ids.map((id) => parseGistSummary(apiGist(id)));
  for (const id of ids) {
    explorer.select(id);
    expect(render()).toMatch(/Loading files/);
    vi.advanceTimersByTime(80);
  }
  expect(gh.calls).toHaveLength(0);
  render();
  vi.advanceTimersByTime(40);
  await setImmediate();
  expect(gh.calls.map((call) => call.path)).toStrictEqual(["/gists/last"]);
  explorer.select("first");
  render();
  explorer.select("last");
  expect(render()).toMatch(/preview content/);
  explorer.select("second");
  render();
  dispose();
  vi.advanceTimersByTime(500);
  expect(gh.calls).toHaveLength(1);
});

it("a failed reload leaves the list visible and shows the reason in the panel", async () => {
  const gh = fakeGh(() => {
    throw new Error("offline");
  });
  const { explorer, render, dispose } = await mountGistViewer(gh);
  explorer.owned = [parseGistSummary(apiGist("cached"))];
  await explorer.load();
  const panel = render();
  dispose();
  expect(panel).toMatch(/Gist cached/);
  expect(panel).toMatch(/Reload failed: offline/);
});
