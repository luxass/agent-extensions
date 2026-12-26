import { describe, expect, it } from "vitest";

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
  it("an edit opens the review with the diff's two sides", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["changed"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    expect(view.mode).toBe("review");
    expect(view.review?.before).toBe("line\n");
    // The editor dropped the final line break. It is put back.
    expect(view.review?.after).toBe("changed\n");
    expect(view.review?.baseUpdatedAt).toBe("2026-01-02T00:00:00Z");
  });

  it("an unchanged edit does not open the review", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["line"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    expect(view.mode).toBe("reading");
    expect(view.review).toBeUndefined();
    expect(view.notice?.text).toBe("No changes.");
  });

  it("Pi expanding tabs and normalizing CRLF does not count as an edit", async () => {
    const explorer = await explorerWithGist("\tone\r\n    one\r\nname\tvalue\r\n");
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["    one\n    one\nname    value"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    expect(view.review).toBeUndefined();
    expect(view.notice?.text).toBe("No changes.");
  });

  it("a CRLF file without a final newline keeps both properties", async () => {
    const explorer = await explorerWithGist("first\r\nsecond");
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["first\nnew\nsecond"] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    expect(view.review?.after).toBe("first\r\nnew\r\nsecond");
  });

  it("inserted lines keep spaces and changed recipes keep tab indentation", async () => {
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
    expect(view.review?.before).toBe(original);
    expect(view.review?.after).toBe("build:\r\n    new\r\n\techo\tname\r\n\tmake test\r\n");
  });

  it("editing again follows the draft's formatting, not the remote version", async () => {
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
    expect(view.review.after).toBe("\tchanged\r\n  second\n\tthird");
  });

  it("editing again keeps the original side and the base version", async () => {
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
    expect(view.review.before).toBe("theirs\n");
    expect(view.review.after).toBe("second try\n");
    expect(view.review.baseUpdatedAt).toBe("2026-05-05T00:00:00Z");
    expect(view.review.conflict).toBe(true);
  });

  it("an empty file is refused", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ editor: ["  "] });
    await runViewerRequest(dialogs, explorer, view, {
      kind: "edit-file",
      gistId: "g",
      filename: "notes.md",
    });
    expect(view.notice?.kind).toBe("error");
    expect(view.review).toBeUndefined();
  });
});

describe("other requests", () => {
  it("adding a file with an existing name stops before the editor", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs, titles } = fakeDialogs({ input: ["notes.md"] });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    expect(view.notice?.text ?? "").toMatch(/already has/);
    expect(titles).toHaveLength(1);
    expect(view.task).toBeUndefined();
  });

  it("adding a file leaves a task that saves it", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ input: ["todo.md"], editor: ["- [ ] ship"] });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    expect(view.task?.label).toBe("Adding todo.md…");
  });

  it("cancelling the new gist dialogs changes nothing", async () => {
    const explorer = await explorerWithGist();
    const view = createViewState();
    const { dialogs } = fakeDialogs({ input: ["About"], select: [undefined] });
    await runViewerRequest(dialogs, explorer, view, { kind: "new-gist" });
    expect(view.task).toBeUndefined();
    expect(view.notice).toBeUndefined();
  });
});

describe("helpers", () => {
  it("keepFinalNewline", () => {
    expect(keepFinalNewline("a\n", "b")).toBe("b\n");
    expect(keepFinalNewline("a", "b")).toBe("b");
    expect(keepFinalNewline("a\n", "b\n")).toBe("b\n");
  });

  it("relativeTime and formatSize", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    expect(relativeTime("2026-12-16T11:59:30Z", now)).toBe("just now");
    expect(relativeTime("2026-12-16T11:00:00Z", now)).toBe("1h ago");
    expect(relativeTime("2026-12-10T12:00:00Z", now)).toBe("6d ago");
    expect(relativeTime("2024-01-01T00:00:00Z", now)).toBe("2024-01-01");
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(2355)).toBe("2.3 KB");
  });
});
