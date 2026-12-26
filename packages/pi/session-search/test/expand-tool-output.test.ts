import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type RevealUi, revealTargetAndReport } from "../src/open-match.ts";
import {
  expandHiddenToolOutput,
  type RevealTarget,
  revealInTranscript,
} from "../src/transcript-scroll.ts";
import { toolTranscript } from "./tool-transcript.ts";

const COLLAPSED_OUTPUT = ["", "$ cat log.txt", "line 1", "line 2", "... (40 more lines)"];
const EXPANDED_OUTPUT = ["", "$ cat log.txt", "line 1", "line 2", "line 3", "the needle is here"];

const target: RevealTarget = {
  identity: { toolCallId: "call-1" },
  needles: [{ text: "the needle is here", occurrence: 0, occurrenceInMessage: 0 }],
};

const rows = {
  toolCallId: "call-1",
  messageRows: ["Let me read the log.", "", ""],
  collapsed: COLLAPSED_OUTPUT,
  expanded: EXPANDED_OUTPUT,
};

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

async function finishReveal<T>(pending: Promise<T>) {
  await vi.runAllTimersAsync();
  return pending;
}

/** Row of the needle in the expanded layout, minus the rows kept above it. */
const MATCHED_ROW_SCROLL =
  rows.messageRows.length + EXPANDED_OUTPUT.indexOf("the needle is here") - 2;
/** Row of the tool component's top, minus the rows kept above it. */
const TOOL_TOP_SCROLL = rows.messageRows.length - 2;

describe("revealing a match inside collapsed tool output", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports collapsed output and shows the top of the tool call", async () => {
    const transcript = toolTranscript(rows);
    const outcome = await revealInTranscript(transcript.tui, target, false);
    expect(outcome).toBe("collapsed");
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
  });

  it("expands the tool component, then lands on the matched row", async () => {
    const transcript = toolTranscript(rows);
    expect(expandHiddenToolOutput(transcript.tui, target)).toBe(true);
    expect(transcript.tool.expanded).toBe(true);
    const outcome = await finishReveal(
      revealInTranscript(transcript.tui, target, false, { afterExpand: true }),
    );
    expect(outcome).toBe("revealed");
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
  });

  it("does not expand a component without setExpanded, and never throws", () => {
    const transcript = toolTranscript({ ...rows, componentCanExpand: false });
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
    const transcript = toolTranscript(rows);
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => globalCalls.push(value));
    await finishReveal(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
    expect(globalCalls, "the global setting stays as it was").toStrictEqual([]);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded that tool output/u);
    expect(ui.notices[0] ?? "").toMatch(/app\.tools\.expand/u);
  });

  it("falls back to expanding all tool output when the component cannot expand", async () => {
    const transcript = toolTranscript({ ...rows, componentCanExpand: false });
    const globalCalls: boolean[] = [];
    const ui = fakeUi((value) => {
      globalCalls.push(value);
      transcript.setExpanded(value);
    });
    await finishReveal(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(globalCalls).toStrictEqual([true]);
    expect(transcript.scrolledTo()).toBe(MATCHED_ROW_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded tool output.*collapse it/u);
  });

  it("shows a notice instead of success when nothing can expand the output", async () => {
    const transcript = toolTranscript({ ...rows, componentCanExpand: false });
    const ui = fakeUi();
    await finishReveal(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Could not expand the tool output/u);
  });

  it("shows a notice when expanding does not bring the match into view", async () => {
    const transcript = toolTranscript({ ...rows, componentCanExpand: false });
    // Expanding all tool output changes nothing in this layout.
    const ui = fakeUi(() => {});
    await finishReveal(revealTargetAndReport(ui, transcript.tui, target, false));
    expect(transcript.scrolledTo()).toBe(TOOL_TOP_SCROLL);
    expect(ui.notices).toHaveLength(1);
    expect(ui.notices[0] ?? "").toMatch(/^Expanded tool output, but could not find the match/u);
  });
});
