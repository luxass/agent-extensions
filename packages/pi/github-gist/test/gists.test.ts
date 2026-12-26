import { describe, expect, it } from "vitest";

import { ghErrorMessage, httpStatusOf } from "../src/gh.ts";
import { GistClient, parseGistDetail, parseGistPages, summaryOf } from "../src/gists.ts";
import { apiGist, fakeGh, methodOf, pathOf } from "./fixtures.ts";

describe("parsing", () => {
  it("reads a gist with its files and revisions", () => {
    const detail = parseGistDetail(
      apiGist("abc", { files: { "a.md": "# A", "b.ts": "let b = 1;" } }),
    );
    expect(detail.id).toBe("abc");
    expect(detail.owner).toBe("me");
    expect(detail.revisions).toBe(2);
    expect(detail.files.map((file) => [file.filename, file.language, file.content])).toStrictEqual([
      ["a.md", "Markdown", "# A"],
      ["b.ts", undefined, "let b = 1;"],
    ]);
  });

  it("an empty description stays empty and a missing URL is built from the id", () => {
    const raw = { ...apiGist("abc"), description: null, html_url: undefined };
    const detail = parseGistDetail(raw);
    expect(detail.description).toBe("");
    expect(detail.url).toBe("https://gist.github.com/abc");
  });

  it("rejects a gist without an id", () => {
    expect(() => parseGistDetail({ files: {} })).toThrow(/without an id/);
  });

  it("flattens slurped pages", () => {
    const output = JSON.stringify([[apiGist("a"), apiGist("b")], [apiGist("c")]]);
    expect(parseGistPages(output).map((gist) => gist.id)).toStrictEqual(["a", "b", "c"]);
  });

  it("the summary of a detail has no file content", () => {
    const summary = summaryOf(parseGistDetail(apiGist("a")));
    expect(summary.files).toStrictEqual([{ filename: "notes.md", language: "Markdown", size: 8 }]);
  });
});

describe("gh errors", () => {
  it("reads the HTTP status and the message", () => {
    const stderr = "gh: Not Found (HTTP 404)\n";
    expect(httpStatusOf(stderr)).toBe(404);
    expect(ghErrorMessage(stderr, 1)).toBe("Not Found (HTTP 404)");
    expect(ghErrorMessage("", 2)).toBe("gh exited with code 2.");
  });
});

describe("GistClient", () => {
  it("lists with pagination", async () => {
    const gh = fakeGh(() => [[apiGist("a")]]);
    const gists = await new GistClient(gh.run).listOwned();
    expect(gists).toHaveLength(1);
    expect(gh.calls[0]?.args).toStrictEqual([
      "api",
      "--paginate",
      "--slurp",
      "/gists?per_page=100",
    ]);
  });

  it("sends a file edit as a PATCH body on standard input", async () => {
    const gh = fakeGh(() => apiGist("a"));
    await new GistClient(gh.run).update("a", { files: { "notes.md": { content: "new" } } });
    const call = gh.calls[0];
    if (!call) expect.fail("Missing call");
    expect(methodOf(call)).toBe("PATCH");
    expect(pathOf(call)).toBe("/gists/a");
    expect(call.args).toContain("--input");
    expect(call.body).toStrictEqual({ files: { "notes.md": { content: "new" } } });
  });

  it("removes a file with a null entry", async () => {
    const gh = fakeGh(() => apiGist("a"));
    await new GistClient(gh.run).update("a", { files: { "old.md": null } });
    expect(gh.calls[0]?.body).toStrictEqual({ files: { "old.md": null } });
  });

  it("creates a gist with the content of each file", async () => {
    const gh = fakeGh(() => apiGist("new"));
    await new GistClient(gh.run).create({ description: "d", public: true, files: { "a.md": "x" } });
    const call = gh.calls[0];
    if (!call) expect.fail("Missing call");
    expect(methodOf(call)).toBe("POST");
    expect(call.body).toStrictEqual({
      description: "d",
      public: true,
      files: { "a.md": { content: "x" } },
    });
  });

  it("escapes the id in the path", async () => {
    const gh = fakeGh(() => undefined);
    await new GistClient(gh.run).delete("a/../b");
    expect(pathOf(gh.calls[0]!)).toBe("/gists/a%2F..%2Fb");
  });
});
