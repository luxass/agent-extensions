import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { GistExplorer } from "../src/explorer.ts";
import { GistClient, parseGistSummary } from "../src/gists.ts";
import { createViewState } from "../src/ui/view-state.ts";
import { showGistViewer } from "../src/ui/viewer.ts";
import { apiGist, fakeGh, methodOf } from "./fixtures.ts";

/** Drive the real viewer with a fake terminal and capture what Pi would paste. */
export async function mountGistViewer(gh: ReturnType<typeof fakeGh>) {
  const client = new GistClient(gh.run);
  const explorer = new GistExplorer(client);
  const view = createViewState();
  const theme = {
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  };
  const editor = { text: "", pastes: [] as string[] };
  const tui = { terminal: { rows: 35 }, requestRender() {} };
  const keys = {
    getKeys: () => [],
    matches: (data: string, key: string) =>
      (data === "\r" && key === "tui.select.confirm") ||
      (data === "esc" && key === "tui.select.cancel"),
  };
  type Factory = (
    host: typeof tui,
    theme: object,
    bindings: typeof keys,
    done: () => void,
  ) => { handleInput(data: string): void; render(width: number): string[]; dispose(): void };
  let component: ReturnType<Factory>;
  let closed = false;
  const ui = {
    getEditorText: () => editor.text,
    pasteToEditor: (text: string) => editor.pastes.push(text),
    custom(factory: Factory) {
      component = factory(tui, theme, keys, () => {
        closed = true;
      });
    },
  };
  await showGistViewer({ ui } as unknown as ExtensionCommandContext, explorer, client, view);
  return {
    explorer,
    view,
    editor,
    render: () => component.render(120).join("\n"),
    dispose: () => component.dispose(),
    closed: () => closed,
    press: (data: string) => component.handleInput(data),
    writes: () => gh.calls.filter((call) => methodOf(call) !== "GET"),
  };
}

export async function readingView(
  gist = apiGist("open", { files: { "a.txt": "a", "b.txt": "b" } }),
) {
  const gh = fakeGh(() => gist);
  const viewer = await mountGistViewer(gh);
  const { explorer, view } = viewer;
  explorer.login = "me";
  explorer.owned = [parseGistSummary(gist), parseGistSummary(apiGist("other"))];
  view.reader.show("open");
  view.mode = "reading";
  explorer.detail("open");
  await new Promise((resolve) => setImmediate(resolve));
  return viewer;
}

export async function reviewView(baseUpdatedAt: string) {
  const viewer = await readingView();
  viewer.view.mode = "review";
  viewer.view.review = {
    gistId: "open",
    filename: "a.txt",
    before: "a",
    after: "edited",
    baseUpdatedAt,
    conflict: false,
  };
  return viewer;
}
