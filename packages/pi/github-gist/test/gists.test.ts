import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ghErrorMessage, httpStatusOf } from "../src/gh.ts";
import { GistClient, parseGistDetail, parseGistPages, summaryOf } from "../src/gists.ts";
import { apiGist, fakeGh, methodOf, pathOf } from "./fixtures.ts";

describe("parsing", () => {
  test("reads a gist with its files and revisions", () => {
    const detail = parseGistDetail(
      apiGist("abc", { files: { "a.md": "# A", "b.ts": "let b = 1;" } }),
    );
    assert.equal(detail.id, "abc");
    assert.equal(detail.owner, "me");
    assert.equal(detail.revisions, 2);
    assert.deepEqual(
      detail.files.map((file) => [file.filename, file.language, file.content]),
      [
        ["a.md", "Markdown", "# A"],
        ["b.ts", undefined, "let b = 1;"],
      ],
    );
  });

  test("an empty description stays empty and a missing URL is built from the id", () => {
    const raw = { ...apiGist("abc"), description: null, html_url: undefined };
    const detail = parseGistDetail(raw);
    assert.equal(detail.description, "");
    assert.equal(detail.url, "https://gist.github.com/abc");
  });

  test("rejects a gist without an id", () => {
    assert.throws(() => parseGistDetail({ files: {} }), /without an id/);
  });

  test("flattens slurped pages", () => {
    const output = JSON.stringify([[apiGist("a"), apiGist("b")], [apiGist("c")]]);
    assert.deepEqual(
      parseGistPages(output).map((gist) => gist.id),
      ["a", "b", "c"],
    );
  });

  test("the summary of a detail has no file content", () => {
    const summary = summaryOf(parseGistDetail(apiGist("a")));
    assert.deepEqual(summary.files, [{ filename: "notes.md", language: "Markdown", size: 8 }]);
  });
});

describe("gh errors", () => {
  test("reads the HTTP status and the message", () => {
    const stderr = "gh: Not Found (HTTP 404)\n";
    assert.equal(httpStatusOf(stderr), 404);
    assert.equal(ghErrorMessage(stderr, 1), "Not Found (HTTP 404)");
    assert.equal(ghErrorMessage("", 2), "gh exited with code 2.");
  });
});

describe("GistClient", () => {
  test("lists with pagination", async () => {
    const gh = fakeGh(() => [[apiGist("a")]]);
    const gists = await new GistClient(gh.run).listOwned();
    assert.equal(gists.length, 1);
    assert.deepEqual(gh.calls[0]?.args, ["api", "--paginate", "--slurp", "/gists?per_page=100"]);
  });

  test("sends a file edit as a PATCH body on standard input", async () => {
    const gh = fakeGh(() => apiGist("a"));
    await new GistClient(gh.run).update("a", { files: { "notes.md": { content: "new" } } });
    const call = gh.calls[0];
    assert.ok(call);
    assert.equal(methodOf(call), "PATCH");
    assert.equal(pathOf(call), "/gists/a");
    assert.ok(call.args.includes("--input"));
    assert.deepEqual(call.body, { files: { "notes.md": { content: "new" } } });
  });

  test("removes a file with a null entry", async () => {
    const gh = fakeGh(() => apiGist("a"));
    await new GistClient(gh.run).update("a", { files: { "old.md": null } });
    assert.deepEqual(gh.calls[0]?.body, { files: { "old.md": null } });
  });

  test("creates a gist with the content of each file", async () => {
    const gh = fakeGh(() => apiGist("new"));
    await new GistClient(gh.run).create({ description: "d", public: true, files: { "a.md": "x" } });
    const call = gh.calls[0];
    assert.ok(call);
    assert.equal(methodOf(call), "POST");
    assert.deepEqual(call.body, {
      description: "d",
      public: true,
      files: { "a.md": { content: "x" } },
    });
  });

  test("escapes the id in the path", async () => {
    const gh = fakeGh(() => undefined);
    await new GistClient(gh.run).delete("a/../b");
    assert.equal(pathOf(gh.calls[0]!), "/gists/a%2F..%2Fb");
  });
});
