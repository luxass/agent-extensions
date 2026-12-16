import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { fileNameProblem, GistConflictError, GistExplorer, gistMatches } from "../src/explorer.ts";
import { GistClient, parseGistSummary } from "../src/gists.ts";
import { apiGist, fakeGh, methodOf, pathOf, type GhCall } from "./fixtures.ts";

/** Lists for a signed-in "me" with two gists of their own and one starred gist of someone else. */
function standardResponses(call: GhCall): unknown {
  const path = pathOf(call);
  if (path === "/user") return { login: "me" };
  if (path?.startsWith("/gists/starred"))
    return [[apiGist("other", { owner: "you", public: true })]];
  if (path?.startsWith("/gists?")) {
    return [
      [
        apiGist("old", {
          public: true,
          updatedAt: "2026-01-01T00:00:00Z",
          description: "Old public",
        }),
        apiGist("new", {
          updatedAt: "2026-02-01T00:00:00Z",
          description: "New secret",
          files: { "plan.md": "x" },
        }),
      ],
    ];
  }
  return undefined;
}

async function loadedExplorer(respond: (call: GhCall) => unknown = standardResponses) {
  const gh = fakeGh(respond);
  const explorer = new GistExplorer(new GistClient(gh.run));
  await explorer.load();
  return { explorer, calls: gh.calls };
}

/** Waits for pending promise callbacks, such as a detail request that a render started. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("adding a gist file", () => {
  test("a file added remotely after the preview loaded is not overwritten", async () => {
    let remote = apiGist("new");
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? remote : standardResponses(call),
    );
    explorer.detail("new");
    await settle();
    remote = apiGist("new", { files: { "notes.md": "notes", "todo.md": "remote" } });
    await assert.rejects(explorer.addFile("new", "todo.md", "local"), /already has todo.md/);
    assert.ok(calls.every((call) => methodOf(call) === "GET"));
    assert.equal(explorer.detail("new").state, "loaded");
    assert.equal(explorer.selected()?.files.length, 2);
  });

  test("an incomplete list cannot establish that the name is free", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? { ...apiGist("new"), truncated: true }
        : standardResponses(call),
    );
    await assert.rejects(explorer.addFile("new", "todo.md", "local"), /incomplete file list/);
    assert.ok(calls.every((call) => methodOf(call) === "GET"));
  });

  test("checks the name immediately before adding a new file", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? apiGist("new") : standardResponses(call),
    );
    await explorer.addFile("new", "todo.md", "local");
    assert.deepEqual(calls.filter((call) => pathOf(call) === "/gists/new").map(methodOf), [
      "GET",
      "PATCH",
    ]);
    assert.deepEqual(calls.at(-1)?.body, { files: { "todo.md": { content: "local" } } });
  });
});

/** Hold the user lookup so writes can finish after the lists return but before load completes. */
function pausedExplorer() {
  let release: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gh = fakeGh((call) => {
    if (methodOf(call) === "POST") return apiGist("created");
    if (methodOf(call) === "PATCH") return apiGist("new", { files: { "renamed.md": "x" } });
    return standardResponses(call);
  });
  const client = new GistClient(async (args, input) => {
    const response = gh.run(args, input);
    if (args.includes("/user")) await gate;
    return response;
  });
  return { explorer: new GistExplorer(client), calls: gh.calls, resume: () => release() };
}

describe("GistExplorer lists", () => {
  test("concurrent loads share one request and keep a creation during the first load", async () => {
    const { explorer, calls, resume } = pausedExplorer();
    const first = explorer.load();
    assert.equal(explorer.load(), first);
    assert.equal(calls.length, 3);
    assert.equal(explorer.loading, true);
    const created = await explorer.create({
      description: "",
      public: false,
      files: { "a.md": "x" },
    });
    resume();
    await first;
    assert.equal(explorer.loading, false);
    assert.equal(explorer.login, "me");
    assert.equal(explorer.selected()?.id, "created");
    assert.equal(explorer.loadedDetail("created"), created);
    assert.deepEqual(explorer.counts(), { all: 3, public: 1, secret: 2, starred: 1 });
  });

  test("a stale reload keeps renames, deletions and star changes in both lists", async () => {
    const { explorer, resume } = pausedExplorer();
    const gist = parseGistSummary(apiGist("new"));
    const other = parseGistSummary(apiGist("other", { owner: "you" }));
    explorer.owned = [gist, parseGistSummary(apiGist("old"))];
    explorer.starred = [other];
    const reload = explorer.load();
    await explorer.toggleStar(other);
    await explorer.toggleStar(gist);
    await explorer.renameFile("new", "plan.md", "renamed.md");
    await explorer.deleteGist("old");
    resume();
    await reload;
    assert.deepEqual(
      explorer.owned?.map((item) => item.id),
      ["new"],
    );
    assert.deepEqual(explorer.starred, explorer.owned);
    assert.equal(explorer.owned?.[0]?.files[0]?.filename, "renamed.md");
    assert.equal(explorer.loadedDetail("new")?.files[0]?.filename, "renamed.md");

    // Only the overlapping reload should replay these writes.
    await explorer.load();
    assert.equal(explorer.loadedDetail("new"), undefined);
    assert.equal(explorer.isStarred("other"), true);
    assert.equal(explorer.isStarred("new"), false);
  });

  test("shows the newest gist first and counts each tab", async () => {
    const { explorer } = await loadedExplorer();
    assert.deepEqual(
      explorer.rows().map((gist) => gist.id),
      ["new", "old"],
    );
    assert.deepEqual(explorer.counts(), { all: 2, public: 1, secret: 1, starred: 1 });
    assert.equal(explorer.selected()?.id, "new");
  });

  test("filters by tab and by search words", async () => {
    const { explorer } = await loadedExplorer();
    explorer.setFilter("public");
    assert.deepEqual(
      explorer.rows().map((gist) => gist.id),
      ["old"],
    );
    explorer.setFilter("all");
    explorer.setQuery("plan");
    assert.deepEqual(
      explorer.rows().map((gist) => gist.id),
      ["new"],
    );
    explorer.setFilter("starred");
    explorer.setQuery("");
    assert.deepEqual(
      explorer.rows().map((gist) => gist.id),
      ["other"],
    );
  });

  test("only the owner can edit", async () => {
    const { explorer } = await loadedExplorer();
    assert.equal(explorer.canEdit({ owner: "me" }), true);
    assert.equal(explorer.canEdit({ owner: "you" }), false);
  });

  test("a failed load keeps the error", async () => {
    const { explorer } = await loadedExplorer(() => {
      throw new Error("not signed in");
    });
    assert.equal(explorer.loadError, "not signed in");
    assert.equal(explorer.loading, false);
  });

  test("the selection moves within the shown gists", async () => {
    const { explorer } = await loadedExplorer();
    explorer.move(1);
    assert.equal(explorer.selected()?.id, "old");
    explorer.move(5);
    assert.equal(explorer.selected()?.id, "old");
    explorer.move(-1);
    assert.equal(explorer.selected()?.id, "new");
  });
});

describe("gistMatches", () => {
  const gist = parseGistSummary(
    apiGist("a", { description: "Wrenlo roadmap", files: { "plan.md": "" } }),
  );

  test("needs every word in the description or a file name", () => {
    assert.equal(gistMatches(gist, "wrenlo plan"), true);
    assert.equal(gistMatches(gist, "wrenlo budget"), false);
    assert.equal(gistMatches(gist, "  "), true);
  });
});

describe("GistExplorer details and changes", () => {
  test("loads a gist once and keeps it", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? apiGist("new") : standardResponses(call),
    );
    assert.equal(explorer.detail("new").state, "loading");
    await settle();
    assert.equal(explorer.detail("new").state, "loaded");
    assert.equal(calls.filter((call) => pathOf(call) === "/gists/new").length, 1);
  });

  test("saving checks that nobody changed the gist since the edit started", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-03-01T00:00:00Z", files: { "plan.md": "theirs" } })
        : standardResponses(call),
    );
    await assert.rejects(
      explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:00Z"),
      (error: unknown) =>
        error instanceof GistConflictError && error.latest.files[0]?.content === "theirs",
    );
    assert.equal(
      calls.some((call) => methodOf(call) === "PATCH"),
      false,
    );
    // The list shows the newer version.
    assert.equal(explorer.rows()[0]?.updatedAt, "2026-03-01T00:00:00Z");
  });

  test("an older version from a stale read is not a conflict", async () => {
    // Right after a save, GitHub can still answer with the version before it.
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-02-01T00:00:00Z" })
        : standardResponses(call),
    );
    await explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:05Z");
    assert.equal(
      calls.some((call) => methodOf(call) === "PATCH"),
      true,
    );
  });

  test("saving with an unchanged gist patches the file", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-02-01T00:00:00Z" })
        : standardResponses(call),
    );
    await explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:00Z");
    const patch = calls.find((call) => methodOf(call) === "PATCH");
    assert.deepEqual(patch?.body, { files: { "plan.md": { content: "mine" } } });
  });

  test("deleting removes the gist from the lists", async () => {
    const { explorer } = await loadedExplorer();
    await explorer.deleteGist("new");
    assert.deepEqual(
      explorer.rows().map((gist) => gist.id),
      ["old"],
    );
  });

  test("starring adds the gist to the starred list, and again removes it", async () => {
    const { explorer, calls } = await loadedExplorer();
    const gist = explorer.selected();
    assert.ok(gist);
    assert.equal(await explorer.toggleStar(gist), true);
    assert.equal(explorer.isStarred("new"), true);
    assert.equal(await explorer.toggleStar(gist), false);
    assert.equal(explorer.isStarred("new"), false);
    assert.deepEqual(calls.filter((call) => pathOf(call) === "/gists/new/star").map(methodOf), [
      "PUT",
      "DELETE",
    ]);
  });

  test("a created gist is selected and shown", async () => {
    const { explorer } = await loadedExplorer((call) =>
      methodOf(call) === "POST"
        ? apiGist("created", { updatedAt: "2026-04-01T00:00:00Z" })
        : standardResponses(call),
    );
    explorer.setFilter("starred");
    await explorer.create({ description: "", public: false, files: { "a.md": "x" } });
    assert.equal(explorer.filter, "all");
    assert.equal(explorer.selected()?.id, "created");
  });
});

describe("fileNameProblem", () => {
  test("rejects empty, nested, and duplicate names", () => {
    const files = [
      { filename: "a.md", language: undefined, size: 0, content: "", truncated: false },
    ];
    assert.match(fileNameProblem(" ", files) ?? "", /required/);
    assert.match(fileNameProblem("dir/a.md", files) ?? "", /cannot contain/);
    assert.match(fileNameProblem("a.md", files) ?? "", /already has/);
    assert.equal(fileNameProblem("b.md", files), undefined);
  });
});
