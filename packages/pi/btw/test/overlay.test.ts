import assert from "node:assert/strict";
import { test } from "node:test";

import type { BtwState } from "../src/session.ts";
import { exchange, openOverlay, paragraphs, styling } from "./fake-tui.ts";

const WIDTH = 72;

/** An answer with the Markdown blocks a model streams: headings, lists, code, tables, and quotes. */
const RICH_ANSWER = [
  "## Findings",
  paragraphs(3),
  "- first item with `code`\n- second item\n\n- loose item after a blank line",
  "1. one\n2. two",
  "```\nconst answer = 42;\n\nconsole.log(answer);\n```",
  "| file | change |\n|---|---|\n| overlay.ts | cache lines |",
  "> a quoted ~~line~~ with a [link](https://example.com)",
  "<!-- hidden -->",
  "Done.",
].join("\n\n");

function streamingState(threadSize: number, text: string): BtwState {
  return {
    thread: Array.from({ length: threadSize }, (_, index) => exchange(index, paragraphs(4))),
    busy: true,
    pending: { question: "Why is it slow?", text, tools: [] },
  };
}

/** Styling calls made by one more render of `overlay` at `width`. */
function stylingForRender(overlay: ReturnType<typeof openOverlay>, width = WIDTH): number {
  styling.reset();
  overlay.render(width);
  return styling.calls();
}

test("a streaming popover renders the same as a freshly opened one", () => {
  const state = streamingState(2, "");
  const overlay = openOverlay(state);

  for (let end = 1; end <= RICH_ANSWER.length; end += 7) {
    state.pending!.text = RICH_ANSWER.slice(0, end).trim();
    assert.deepEqual(overlay.render(WIDTH), openOverlay(state).render(WIDTH), `at ${end} chars`);
  }

  state.pending!.tools.push({ id: "1", name: "read", detail: "src/overlay.ts", status: "running" });
  assert.deepEqual(overlay.render(WIDTH), openOverlay(state).render(WIDTH));

  // The answer finishes: it joins the thread and the pending exchange is cleared.
  state.thread.push(exchange(2, RICH_ANSWER));
  state.pending = undefined;
  state.busy = false;
  assert.deepEqual(overlay.render(WIDTH), openOverlay(state).render(WIDTH));

  assert.deepEqual(overlay.render(WIDTH - 20), openOverlay(state).render(WIDTH - 20));

  // Restoring another branch replaces the thread with one of the same length.
  state.thread = state.thread.map((_, index) => exchange(index + 10, paragraphs(2, "Restored")));
  assert.deepEqual(overlay.render(WIDTH), openOverlay(state).render(WIDTH));

  // A comment alone shows nothing, which Markdown's render cache reports differently.
  state.pending = { question: "And now?", text: "<!-- hidden -->", tools: [] };
  overlay.render(WIDTH);
  assert.deepEqual(overlay.render(WIDTH), openOverlay(state).render(WIDTH));
});

test("rendering again without changes does the same work for a short and a long thread", () => {
  const short = openOverlay(streamingState(1, paragraphs(1)));
  const long = openOverlay(streamingState(15, paragraphs(40)));
  short.render(WIDTH);
  long.render(WIDTH);

  // Keystrokes and scrolling render again with the same thread and answer.
  assert.equal(stylingForRender(long), stylingForRender(short));
});

test("streaming more text restyles only the end of the answer", () => {
  const shortState = streamingState(0, paragraphs(2));
  const longState = streamingState(0, paragraphs(40));
  const short = openOverlay(shortState);
  const long = openOverlay(longState);
  short.render(WIDTH);
  long.render(WIDTH);

  shortState.pending!.text += " More **streamed** words.";
  longState.pending!.text += " More **streamed** words.";

  assert.equal(stylingForRender(long), stylingForRender(short));
});

test("invalidate restyles the thread and the answer", () => {
  const overlay = openOverlay(streamingState(3, paragraphs(5)));
  const firstRender = stylingForRender(overlay);
  const unchanged = stylingForRender(overlay);

  overlay.invalidate();

  assert.ok(unchanged < firstRender);
  assert.equal(stylingForRender(overlay), firstRender);
});
