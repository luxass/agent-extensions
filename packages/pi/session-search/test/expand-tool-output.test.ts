import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { type RevealUi, revealTargetAndReport } from "../src/open-match.ts";
import {
  expandHiddenToolOutput,
  type RevealTarget,
  revealInTranscript,
} from "../src/transcript-scroll.ts";

const COLLAPSED_OUTPUT = ["", "$ cat log.txt", "line 1", "line 2", "... (40 more lines)"];
const EXPANDED_OUTPUT = ["", "$ cat log.txt", "line 1", "line 2", "line 3", "the needle is here"];

const target: RevealTarget = {
  identity: { toolCallId: "call-1" },
  needles: [{ text: "the needle is here", occurrence: 0, occurrenceInMessage: 0 }],
};

interface FakeTranscript {
  tui: never;
  tool: Record<string, unknown>;
  scrolledTo: () => number | undefined;
  setExpanded: (expanded: boolean) => void;
}

/**
 * A fullscreen layout with one message and one tool component. The tool's
 * output shows the needle only while it is expanded, like pi's collapsed
 * tool output. The layout is rebuilt on every read, as after a re-render.
 */
function fakeTranscript(options: { componentCanExpand: boolean }): FakeTranscript {
  let expanded = false;
  let scrolledTo: number | undefined;
  const tool: Record<string, unknown> = { toolCallId: "call-1", expanded: false };
  if (options.componentCanExpand) {
    tool.setExpanded = (value: boolean) => {
      expanded = value;
      tool.expanded = value;
    };
  }
  const scrollView = {
    scrollTo(row: number) {
      scrolledTo = row;
    },
  };
  const message = { messageId: "a1" };
  const tui = {
    mode: "fullscreen",
    requestRender() {},
    get currentLayout() {
      const messageRows = ["Let me read the log.", "", ""];
      const toolRows = expanded ? EXPANDED_OUTPUT : COLLAPSED_OUTPUT;
      const rows = [...messageRows, ...toolRows];
      const content = {
        childLines: {
          children: [message, tool],
          parts: [messageRows, toolRows],
          lines: rows,
        },
      };
      return {
        primaryScrollView: scrollView,
        root: {
          children: [
            {
              scrollView,
              scrollContentLines: rows,
              children: [{ component: content, children: [] }],
            },
          ],
        },
      };
    },
  };
  return {
    tui: tui as never,
    tool,
    scrolledTo: () => scrolledTo,
    setExpanded: (value: boolean) => {
      expanded = value;
    },
  };
}

interface FakeUi extends RevealUi {
  notices: string[];
}

function fakeUi(setToolsExpanded?: (expanded: boolean) => void): FakeUi {
  const notices: string[] = [];
  const ui: FakeUi = {
    notices,
    notify(message: string) {
      notices.push(message);
    },
  };
  if (setToolsExpanded !== undefined) {
    let toolsExpanded = false;
    ui.getToolsExpanded = () => toolsExpanded;
    ui.setToolsExpanded = (value: boolean) => {
      toolsExpanded = value;
      setToolsExpanded(value);
    };
  }
  return ui;
}

/** Runs a promise to completion while advancing the mocked timers it waits on. */
async function runWithTimers<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => {
    settled = true;
  });
  for (let step = 0; step < 200; step += 1) {
    if (settled) {
      break;
    }
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(50);
  }
  return tracked;
}

/** Row of the needle in the expanded layout, minus the rows kept above it. */
const MATCHED_ROW_SCROLL = 3 + EXPANDED_OUTPUT.indexOf("the needle is here") - 2;
/** Row of the tool component's top, minus the rows kept above it. */
const TOOL_TOP_SCROLL = 3 - 2;

describe("revealing a match inside collapsed tool output", () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  it("reports collapsed output and shows the top of the tool call", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    const outcome = await runWithTimers(revealInTranscript(transcript.tui, target, false));
    assert.equal(outcome, "collapsed");
    assert.equal(transcript.scrolledTo(), TOOL_TOP_SCROLL);
  });

  it("expands the tool component, then lands on the matched row", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    assert.equal(expandHiddenToolOutput(transcript.tui, target), true);
    assert.equal(transcript.tool.expanded, true);
    const outcome = await runWithTimers(
      revealInTranscript(transcript.tui, target, false, { afterExpand: true }),
    );
    assert.equal(outcome, "revealed");
    assert.equal(transcript.scrolledTo(), MATCHED_ROW_SCROLL);
  });

  it("does not expand a component without setExpanded, and never throws", () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    assert.equal(expandHiddenToolOutput(transcript.tui, target), false);
    assert.equal(expandHiddenToolOutput(undefined, target), false);
    const broken = {
      mode: "fullscreen",
      requestRender() {},
      get currentLayout(): never {
        throw new Error("internal change");
      },
    } as never;
    assert.equal(expandHiddenToolOutput(broken, target), false);
  });

  it("expands one component when it can and says so", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => globalCalls.push(value));
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    assert.equal(transcript.scrolledTo(), MATCHED_ROW_SCROLL);
    assert.deepEqual(globalCalls, [], "the global setting stays as it was");
    assert.equal(ui.notices.length, 1);
    assert.match(ui.notices[0] ?? "", /^Expanded that tool output/u);
    assert.match(ui.notices[0] ?? "", /app\.tools\.expand/u);
  });

  it("falls back to expanding all tool output when the component cannot expand", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => {
      globalCalls.push(value);
      transcript.setExpanded(value);
    });
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    assert.deepEqual(globalCalls, [true]);
    assert.equal(transcript.scrolledTo(), MATCHED_ROW_SCROLL);
    assert.equal(ui.notices.length, 1);
    assert.match(ui.notices[0] ?? "", /^Expanded tool output.*collapse it/u);
  });

  it("shows a notice instead of success when nothing can expand the output", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    const ui = fakeUi();
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    assert.equal(transcript.scrolledTo(), TOOL_TOP_SCROLL);
    assert.equal(ui.notices.length, 1);
    assert.match(ui.notices[0] ?? "", /^Could not expand the tool output/u);
  });

  it("shows a notice when expanding does not bring the match into view", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    // Expanding all tool output changes nothing in this layout.
    const ui = fakeUi(() => {});
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    assert.equal(transcript.scrolledTo(), TOOL_TOP_SCROLL);
    assert.equal(ui.notices.length, 1);
    assert.match(ui.notices[0] ?? "", /^Expanded tool output, but could not find the match/u);
  });
});
