import { describe, expect, it } from "vitest";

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
  it("a file added remotely after the preview loaded is not overwritten", async () => {
    let remote = apiGist("new");
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? remote : standardResponses(call),
    );
    explorer.detail("new");
    await settle();
    remote = apiGist("new", { files: { "notes.md": "notes", "todo.md": "remote" } });
    await expect(explorer.addFile("new", "todo.md", "local")).rejects.toThrow(
      /already has todo.md/,
    );
    expect(calls.every((call) => methodOf(call) === "GET")).toBeTruthy();
    expect(explorer.detail("new").state).toBe("loaded");
    expect(explorer.selected()?.files.length).toBe(2);
  });

  it("an incomplete list cannot establish that the name is free", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? { ...apiGist("new"), truncated: true }
        : standardResponses(call),
    );
    await expect(explorer.addFile("new", "todo.md", "local")).rejects.toThrow(
      /incomplete file list/,
    );
    expect(calls.every((call) => methodOf(call) === "GET")).toBeTruthy();
  });

  it("checks the name immediately before adding a new file", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? apiGist("new") : standardResponses(call),
    );
    await explorer.addFile("new", "todo.md", "local");
    expect(calls.filter((call) => pathOf(call) === "/gists/new").map(methodOf)).toStrictEqual([
      "GET",
      "PATCH",
    ]);
    expect(calls.at(-1)?.body).toStrictEqual({ files: { "todo.md": { content: "local" } } });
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
  it("concurrent loads share one request and keep a creation during the first load", async () => {
    const { explorer, calls, resume } = pausedExplorer();
    const first = explorer.load();
    expect(explorer.load()).toBe(first);
    expect(calls).toHaveLength(3);
    expect(explorer.loading).toBe(true);
    const created = await explorer.create({
      description: "",
      public: false,
      files: { "a.md": "x" },
    });
    resume();
    await first;
    expect(explorer.loading).toBe(false);
    expect(explorer.login).toBe("me");
    expect(explorer.selected()?.id).toBe("created");
    expect(explorer.loadedDetail("created")).toBe(created);
    expect(explorer.counts()).toStrictEqual({ all: 3, public: 1, secret: 2, starred: 1 });
  });

  it("a stale reload keeps renames, deletions and star changes in both lists", async () => {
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
    expect(explorer.owned?.map((item) => item.id)).toStrictEqual(["new"]);
    expect(explorer.starred).toStrictEqual(explorer.owned);
    expect(explorer.owned?.[0]?.files[0]?.filename).toBe("renamed.md");
    expect(explorer.loadedDetail("new")?.files[0]?.filename).toBe("renamed.md");

    // Only the overlapping reload should replay these writes.
    await explorer.load();
    expect(explorer.loadedDetail("new")).toBeUndefined();
    expect(explorer.isStarred("other")).toBe(true);
    expect(explorer.isStarred("new")).toBe(false);
  });

  it("shows the newest gist first and counts each tab", async () => {
    const { explorer } = await loadedExplorer();
    expect(explorer.rows().map((gist) => gist.id)).toStrictEqual(["new", "old"]);
    expect(explorer.counts()).toStrictEqual({ all: 2, public: 1, secret: 1, starred: 1 });
    expect(explorer.selected()?.id).toBe("new");
  });

  it("filters by tab and by search words", async () => {
    const { explorer } = await loadedExplorer();
    explorer.setFilter("public");
    expect(explorer.rows().map((gist) => gist.id)).toStrictEqual(["old"]);
    explorer.setFilter("all");
    explorer.setQuery("plan");
    expect(explorer.rows().map((gist) => gist.id)).toStrictEqual(["new"]);
    explorer.setFilter("starred");
    explorer.setQuery("");
    expect(explorer.rows().map((gist) => gist.id)).toStrictEqual(["other"]);
  });

  it("only the owner can edit", async () => {
    const { explorer } = await loadedExplorer();
    expect(explorer.canEdit({ owner: "me" })).toBe(true);
    expect(explorer.canEdit({ owner: "you" })).toBe(false);
  });

  it("a failed load keeps the error", async () => {
    const { explorer } = await loadedExplorer(() => {
      throw new Error("not signed in");
    });
    expect(explorer.loadError).toBe("not signed in");
    expect(explorer.loading).toBe(false);
  });

  it("the selection moves within the shown gists", async () => {
    const { explorer } = await loadedExplorer();
    explorer.move(1);
    expect(explorer.selected()?.id).toBe("old");
    explorer.move(5);
    expect(explorer.selected()?.id).toBe("old");
    explorer.move(-1);
    expect(explorer.selected()?.id).toBe("new");
  });
});

describe("gistMatches", () => {
  const gist = parseGistSummary(
    apiGist("a", { description: "Wrenlo roadmap", files: { "plan.md": "" } }),
  );

  it("needs every word in the description or a file name", () => {
    expect(gistMatches(gist, "wrenlo plan")).toBe(true);
    expect(gistMatches(gist, "wrenlo budget")).toBe(false);
    expect(gistMatches(gist, "  ")).toBe(true);
  });
});

describe("GistExplorer details and changes", () => {
  it("loads a gist once and keeps it", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new" ? apiGist("new") : standardResponses(call),
    );
    expect(explorer.detail("new").state).toBe("loading");
    await settle();
    expect(explorer.detail("new").state).toBe("loaded");
    expect(calls.filter((call) => pathOf(call) === "/gists/new")).toHaveLength(1);
  });

  it("saving checks that nobody changed the gist since the edit started", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-03-01T00:00:00Z", files: { "plan.md": "theirs" } })
        : standardResponses(call),
    );
    await expect(
      explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:00Z"),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof GistConflictError && error.latest.files[0]?.content === "theirs",
    );
    expect(calls.some((call) => methodOf(call) === "PATCH")).toBe(false);
    // The list shows the newer version.
    expect(explorer.rows()[0]?.updatedAt).toBe("2026-03-01T00:00:00Z");
  });

  it("an older version from a stale read is not a conflict", async () => {
    // Right after a save, GitHub can still answer with the version before it.
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-02-01T00:00:00Z" })
        : standardResponses(call),
    );
    await explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:05Z");
    expect(calls.some((call) => methodOf(call) === "PATCH")).toBe(true);
  });

  it("saving with an unchanged gist patches the file", async () => {
    const { explorer, calls } = await loadedExplorer((call) =>
      pathOf(call) === "/gists/new"
        ? apiGist("new", { updatedAt: "2026-02-01T00:00:00Z" })
        : standardResponses(call),
    );
    await explorer.saveFile("new", "plan.md", "mine", "2026-02-01T00:00:00Z");
    const patch = calls.find((call) => methodOf(call) === "PATCH");
    expect(patch?.body).toStrictEqual({ files: { "plan.md": { content: "mine" } } });
  });

  it("deleting removes the gist from the lists", async () => {
    const { explorer } = await loadedExplorer();
    await explorer.deleteGist("new");
    expect(explorer.rows().map((gist) => gist.id)).toStrictEqual(["old"]);
  });

  it("starring adds the gist to the starred list, and again removes it", async () => {
    const { explorer, calls } = await loadedExplorer();
    const gist = explorer.selected();
    if (!gist) expect.fail("Missing gist");
    expect(await explorer.toggleStar(gist)).toBe(true);
    expect(explorer.isStarred("new")).toBe(true);
    expect(await explorer.toggleStar(gist)).toBe(false);
    expect(explorer.isStarred("new")).toBe(false);
    expect(calls.filter((call) => pathOf(call) === "/gists/new/star").map(methodOf)).toStrictEqual([
      "PUT",
      "DELETE",
    ]);
  });

  it("a created gist is selected and shown", async () => {
    const { explorer } = await loadedExplorer((call) =>
      methodOf(call) === "POST"
        ? apiGist("created", { updatedAt: "2026-04-01T00:00:00Z" })
        : standardResponses(call),
    );
    explorer.setFilter("starred");
    await explorer.create({ description: "", public: false, files: { "a.md": "x" } });
    expect(explorer.filter).toBe("all");
    expect(explorer.selected()?.id).toBe("created");
  });
});

describe("fileNameProblem", () => {
  it("rejects empty, nested, and duplicate names", () => {
    const files = [
      { filename: "a.md", language: undefined, size: 0, content: "", truncated: false },
    ];
    expect(fileNameProblem(" ", files) ?? "").toMatch(/required/);
    expect(fileNameProblem("dir/a.md", files) ?? "").toMatch(/cannot contain/);
    expect(fileNameProblem("a.md", files) ?? "").toMatch(/already has/);
    expect(fileNameProblem("b.md", files)).toBeUndefined();
  });
});
