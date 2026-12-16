import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { GistExplorer } from "../src/explorer.ts";
import { formatSize, relativeTime } from "../src/format.ts";
import { GistClient } from "../src/gists.ts";
import { keepFinalNewline, runViewerRequest, type RequestDialogs } from "../src/requests.ts";
import { createViewState } from "../src/ui/view-state.ts";
import { apiGist, fakeGh, pathOf } from "./fixtures.ts";

/** An explorer with one loaded gist "g" that holds notes.md. */
async function explorerWithGist(content = "line\n") {
  const gh = fakeGh((call) => {
    const path = pathOf(call);
    if (path === "/user") return { login: "me" };
    if (path?.startsWith("/gists?") || path?.startsWith("/gists/starred")) return [[]];
    return apiGist("g", { files: { "notes.md": content } });
  });
  const explorer = new GistExplorer(new GistClient(gh.run));
  await explorer.load();
  explorer.detail("g");
  await new Promise((resolve) => setImmediate(resolve));
  return explorer;
}

/** Dialogs that answer from queues and record their titles. */
function fakeDialogs(answers: {
  input?: (string | undefined)[];
  editor?: (string | undefined)[];
  select?: (string | undefined)[];
}) {
  const titles: string[] = [];
  const dialogs: RequestDialogs = {
    input: async (title) => {
      titles.push(title);
      return answers.input?.shift();
    },
    editor: async (title) => {
      titles.push(title);
      return answers.editor?.shift();
    },
    select: async (title) => {
      titles.push(title);
      return answers.select?.shift();
    },
  };
  return { dialogs, titles };
}

describe("editing a file", () => {
  test("an edit opens the review with the diff's two sides", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["changed"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.mode, "review");
    assert.equal(view.review?.before, "line\n");
    // The editor dropped the final line break. It is put back.
    assert.equal(view.review?.after, "changed\n");
    assert.equal(view.review?.baseUpdatedAt, "2026-01-02T00:00:00Z");
  });

  test("an unchanged edit does not open the review", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["line"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.mode, "reading");
    assert.equal(view.review, undefined);
    assert.equal(view.notice?.text, "No changes.");
  });

  test("Pi expanding tabs and normalizing CRLF does not count as an edit", async () => {
    const explorer = await explorerWithGist("\tone\r\n    one\r\nname\tvalue\r\n");
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["    one\n    one\nname    value"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.review, undefined);
    assert.equal(view.notice?.text, "No changes.");
  });

  test("a CRLF file without a final newline keeps both properties", async () => {
    const explorer = await explorerWithGist("first\r\nsecond");
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["first\nnew\nsecond"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.review?.after, "first\r\nnew\r\nsecond");
  });

  test("inserted lines keep spaces and changed recipes keep tab indentation", async () => {
    const original = "build:\r\n\techo\tname\r\n\tmake\r\n";
    const explorer = await explorerWithGist(original);
    const view = createViewState();
    const { dialogs } = fakeDialogs({
      editor: ["build:\n    new\n    echo    name\n    make test"],
    });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.review?.before, original);
    assert.equal(view.review?.after, "build:\r\n    new\r\n\techo\tname\r\n\tmake test\r\n");
  });

  test("editing again follows the draft's formatting, not the remote version", async () => {
    const explorer = await explorerWithGist("remote\n");
    const view = createViewState();
    view.review = {
      gistId: "g",
      filename: "notes.md",
      before: "remote\n",
      after: "\tfirst\r\n\tsecond\n\tthird",
      baseUpdatedAt: "2026-05-05T00:00:00Z",
      conflict: true,
    };
    const { dialogs } = fakeDialogs({ editor: ["    changed\n  second\n    third"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.review.after, "\tchanged\r\n  second\n\tthird");
  });

  test("editing again keeps the original side and the base version", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    view.review = {
      gistId: "g",
      filename: "notes.md",
      before: "theirs\n",
      after: "first try\n",
      baseUpdatedAt: "2026-05-05T00:00:00Z",
      conflict: true,
    };
    const { dialogs } = fakeDialogs({ editor: ["second try"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.review.before, "theirs\n");
    assert.equal(view.review.after, "second try\n");
    assert.equal(view.review.baseUpdatedAt, "2026-05-05T00:00:00Z");
    assert.equal(view.review.conflict, true);
  });

  test("an empty file is refused", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["  "] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    assert.equal(view.notice?.kind, "error");
    assert.equal(view.review, undefined);
  });
});

describe("other requests", () => {
  test("adding a file with an existing name stops before the editor", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs, titles } = fakeDialogs({ input: ["notes.md"] });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    assert.match(view.notice?.text ?? "", /already has/);
    assert.equal(titles.length, 1);
    assert.equal(view.task, undefined);
  });

  test("adding a file leaves a task that saves it", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ input: ["todo.md"], editor: ["- [ ] ship"] });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    assert.equal(view.task?.label, "Adding todo.md…");
  });

  test("cancelling the new gist dialogs changes nothing", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ input: ["About"], select: [undefined] });
    await runViewerRequest(dialogs, explorer, view, { kind: "new-gist" });
    assert.equal(view.task, undefined);
    assert.equal(view.notice, undefined);
  });
});

describe("helpers", () => {
  test("keepFinalNewline", () => {
    assert.equal(keepFinalNewline("a\n", "b"), "b\n");
    assert.equal(keepFinalNewline("a", "b"), "b");
    assert.equal(keepFinalNewline("a\n", "b\n"), "b\n");
  });

  test("relativeTime and formatSize", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    assert.equal(relativeTime("2026-12-16T11:59:30Z", now), "just now");
    assert.equal(relativeTime("2026-12-16T11:00:00Z", now), "1h ago");
    assert.equal(relativeTime("2026-12-10T12:00:00Z", now), "6d ago");
    assert.equal(relativeTime("2024-01-01T00:00:00Z", now), "2024-01-01");
    assert.equal(formatSize(512), "512 B");
    assert.equal(formatSize(2355), "2.3 KB");
  });
});
