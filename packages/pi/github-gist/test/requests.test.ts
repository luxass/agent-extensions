import { setImmediate } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { GistExplorer } from "../src/explorer.ts";
import { formatSize, relativeTime } from "../src/format.ts";
import { GistClient } from "../src/gists.ts";
import { keepFinalNewline, runViewerRequest, type RequestDialogs } from "../src/requests.ts";
import { createViewState, type PendingEdit } from "../src/ui/view-state.ts";
import { apiGist, fakeGh } from "./fixtures.ts";

const file = { gistId: "g", filename: "notes.md" };

async function explorerWithGist(content = "line\n") {
  const gh = fakeGh(() => apiGist(file.gistId, { files: { [file.filename]: content } }));
  const explorer = new GistExplorer(new GistClient(gh.run));
  explorer.detail(file.gistId);
  await setImmediate();
  return { explorer, calls: gh.calls };
}

function fakeDialogs(answers: { input?: string; editor?: string }) {
  return {
    input: vi.fn(async () => answers.input),
    editor: vi.fn(async () => answers.editor),
    select: vi.fn(async () => undefined),
  } satisfies RequestDialogs;
}

async function editFile(original: string, edited: string, review?: PendingEdit) {
  const { explorer } = await explorerWithGist(original);
  const view = createViewState();
  view.review = review;
  await runViewerRequest(fakeDialogs({ editor: edited }), explorer, view, {
    kind: "edit-file",
    ...file,
  });
  return view;
}

describe("editing a file", () => {
  it("opens the review with both sides and restores the dropped final newline", async () => {
    const view = await editFile("line\n", "changed");
    expect(view.mode).toBe("review");
    expect(view.review?.before).toBe("line\n");
    expect(view.review?.after).toBe("changed\n");
    expect(view.review?.baseUpdatedAt).toBe("2026-01-02T00:00:00Z");
  });

  it.each([
    ["dropping the final newline", "line\n", "line"],
    [
      "expanding tabs and normalizing CRLF",
      "\tone\r\n    one\r\nname\tvalue\r\n",
      "    one\n    one\nname    value",
    ],
  ])("%s does not count as an edit", async (_change, original, edited) => {
    const view = await editFile(original, edited);
    expect(view.mode).toBe("reading");
    expect(view.review).toBeUndefined();
    expect(view.notice?.text).toBe("No changes.");
  });

  it("a CRLF file without a final newline keeps both properties", async () => {
    const view = await editFile("first\r\nsecond", "first\nnew\nsecond");
    expect(view.review?.after).toBe("first\r\nnew\r\nsecond");
  });

  it("inserted lines keep spaces and changed recipes keep tab indentation", async () => {
    const original = "build:\r\n\techo\tname\r\n\tmake\r\n";
    const view = await editFile(original, "build:\n    new\n    echo    name\n    make test");
    expect(view.review?.before).toBe(original);
    expect(view.review?.after).toBe("build:\r\n    new\r\n\techo\tname\r\n\tmake test\r\n");
  });

  it("editing again follows the draft's formatting, not the remote version", async () => {
    const view = await editFile("remote\n", "    changed\n  second\n    third", {
      ...file,
      before: "remote\n",
      after: "\tfirst\r\n\tsecond\n\tthird",
      baseUpdatedAt: "2026-05-05T00:00:00Z",
      conflict: true,
    });
    expect(view.review?.after).toBe("\tchanged\r\n  second\n\tthird");
  });

  it("editing again keeps the original side and the base version", async () => {
    const draft = {
      ...file,
      before: "theirs\n",
      after: "first try\n",
      baseUpdatedAt: "2026-05-05T00:00:00Z",
      conflict: true,
    };
    const view = await editFile("line\n", "second try", { ...draft });
    expect(view.review).toStrictEqual({ ...draft, after: "second try\n" });
  });

  it("an empty file is refused", async () => {
    const view = await editFile("line\n", "  ");
    expect(view.notice?.kind).toBe("error");
    expect(view.notice?.text).toMatch(/empty file/);
    expect(view.review).toBeUndefined();
  });
});

describe("other requests", () => {
  it("adding a file with an existing name stops before the editor", async () => {
    const { explorer, calls } = await explorerWithGist();
    const view = createViewState();
    const dialogs = fakeDialogs({ input: "notes.md" });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    expect(view.notice?.text).toMatch(/already has/);
    expect(dialogs.input).toHaveBeenCalledOnce();
    expect(dialogs.editor).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.method !== "GET")).toStrictEqual([]);
    expect(view.task).toBeUndefined();
  });

  it("adding a file leaves a task that saves it", async () => {
    const { explorer, calls } = await explorerWithGist();
    const view = createViewState();
    const dialogs = fakeDialogs({ input: "todo.md", editor: "- [ ] ship" });
    await runViewerRequest(dialogs, explorer, view, { kind: "add-file", gistId: "g" });
    expect(view.task?.label).toBe("Adding todo.md…");
    expect(calls.map((call) => call.method)).toStrictEqual(["GET"]);
    await view.task?.run();
    expect(calls.slice(1)).toMatchObject([
      { method: "GET", path: "/gists/g" },
      { method: "PATCH", path: "/gists/g" },
    ]);
    expect(calls[2]?.body).toStrictEqual({ files: { "todo.md": { content: "- [ ] ship" } } });
  });

  it("cancelling the new gist dialogs changes nothing", async () => {
    const gh = fakeGh(() => undefined);
    const explorer = new GistExplorer(new GistClient(gh.run));
    const view = createViewState();
    const dialogs = fakeDialogs({ input: "About" });
    await runViewerRequest(dialogs, explorer, view, { kind: "new-gist" });
    expect(dialogs.select).toHaveBeenCalledOnce();
    expect(dialogs.input).toHaveBeenCalledOnce();
    expect(dialogs.editor).not.toHaveBeenCalled();
    expect(gh.calls).toStrictEqual([]);
    expect(view.task).toBeUndefined();
    expect(view.notice).toBeUndefined();
  });
});

it("keepFinalNewline leaves matching endings alone", () => {
  expect(keepFinalNewline("a", "b")).toBe("b");
  expect(keepFinalNewline("a\n", "b\n")).toBe("b\n");
});

it("relativeTime and formatSize format gist metadata", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  expect(relativeTime("2026-12-16T11:59:30Z", now)).toBe("just now");
  expect(relativeTime("2026-12-16T11:00:00Z", now)).toBe("1h ago");
  expect(relativeTime("2026-12-10T12:00:00Z", now)).toBe("6d ago");
  expect(relativeTime("2024-01-01T00:00:00Z", now)).toBe("2024-01-01");
  expect(formatSize(512)).toBe("512 B");
  expect(formatSize(2355)).toBe("2.3 KB");
});
