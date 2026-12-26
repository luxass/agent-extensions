import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    vi.advanceTimersByTime(50);
  }
  return tracked;
}

/** Row of the needle in the expanded layout, minus the rows kept above it. */
const MATCHED_ROW_SCROLL = 3 + EXPANDED_OUTPUT.indexOf("the needle is here") - 2;
/** Row of the tool component's top, minus the rows kept above it. */
const TOOL_TOP_SCROLL = 3 - 2;

describe("revealing a match inside collapsed tool output", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports collapsed output and shows the top of the tool call", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    const outcome = await runWithTimers(revealInTranscript(transcript.tui, target, false));
    expect(outcome).toBe("collapsed");
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
  });

  it("expands the tool component, then lands on the matched row", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    expect(expandHiddenToolOutput(transcript.tui, target)).toBe(true);
    expect(transcript.tool.expanded).toBe(true);
    const outcome = await runWithTimers(
      revealInTranscript(transcript.tui, target, false, { afterExpand: true }),
    );
    expect(outcome).toBe("revealed");
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
  });

  it("does not expand a component without setExpanded, and never throws", () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    expect(expandHiddenToolOutput(transcript.tui, target)).toBe(false);
    expect(expandHiddenToolOutput(undefined, target)).toBe(false);
    const broken = {
      mode: "fullscreen",
      requestRender() {},
      get currentLayout(): never {
        throw new Error("internal change");
      },
    } as never;
    expect(expandHiddenToolOutput(broken, target)).toBe(false);
  });

  it("expands one component when it can and says so", async () => {
    const transcript = fakeTranscript({ componentCanExpand: true });
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => globalCalls.push(value));
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
    expect(globalCalls, "the global setting stays as it was").toStrictEqual([]);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded that tool output/u);
    expect(ui.notices[0] ?? "").toMatch(/app\.tools\.expand/u);
  });

  it("falls back to expanding all tool output when the component cannot expand", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => {
      globalCalls.push(value);
      transcript.setExpanded(value);
    });
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(globalCalls).toStrictEqual([true]);
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded tool output.*collapse it/u);
  });

  it("shows a notice instead of success when nothing can expand the output", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    const ui = fakeUi();
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Could not expand the tool output/u);
  });

  it("shows a notice when expanding does not bring the match into view", async () => {
    const transcript = fakeTranscript({ componentCanExpand: false });
    // Expanding all tool output changes nothing in this layout.
    const ui = fakeUi(() => {});
    await runWithTimers(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded tool output, but could not find the match/u);
  });
});
