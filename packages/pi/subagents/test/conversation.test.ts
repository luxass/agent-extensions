import { initTheme, type AgentSession } from "@earendil-works/pi-coding-agent";
import { Text, type TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import type { SubagentManager, SubagentRecord } from "../src/manager.ts";
import { SubagentConversation } from "../src/ui/conversation.ts";
import { sampleRecord, sampleTranscript } from "./fixtures.ts";

// Pi's message components draw with Pi's theme.
initTheme("dark");

type TranscriptMessage = AgentSession["messages"][number];

const WIDTH = 100;
const HEIGHT = 30;

/**
 * A conversation over a transcript the test controls. `probe` calls are drawn by a tool definition
 * that counts how often the conversation creates a tool component for it.
 */
function openConversation(initial: TranscriptMessage[] | undefined) {
  const state = { messages: initial, toolComponents: 0, resultsDrawn: 0 };
  const probe = {
    name: "probe",
    label: "probe",
    description: "Reads a file.",
    parameters: {},
    execute: () => Promise.reject(new Error("not run in tests")),
    renderCall: (args: { path: string }) => new Text(`probe ${args.path}`, 0, 0),
    renderResult: (result: { content: { type: string; text?: string }[] }) => {
      state.resultsDrawn++;
      return new Text(result.content.map((part) => part.text ?? "").join("\n"), 0, 0);
    },
  };
  const manager = {
    transcript: () => state.messages,
    toolDefinition: (_record: SubagentRecord, name: string) => {
      state.toolComponents++;
      return name === "probe" ? probe : undefined;
    },
  } as unknown as SubagentManager;
  const tui = { requestRender() {}, terminal: { rows: 40, columns: 120 } } as unknown as TUI;
  const conversation = new SubagentConversation(tui, countingTheme().theme, manager, "/tmp");
  return { conversation, state };
}

function running(fields: Partial<SubagentRecord> = {}): SubagentRecord {
  return sampleRecord({ status: "running", turns: 0, toolUses: 0, ...fields });
}

/** Every line of the conversation, from a render tall enough to hold all of it, without padding. */
function allLines(conversation: SubagentConversation): string[] {
  const lines = conversation
    .render(WIDTH, 500)
    // oxlint-disable-next-line no-control-regex -- the test compares text without SGR codes.
    .map((line) => line.replace(/\u001b\[[0-9;]*m/g, "").trimEnd());
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Counts lines cleaned of OSC sequences while `step` runs. */
function oscCleanups(step: () => void): number {
  const replace = vi.spyOn(String.prototype, "replace");
  try {
    step();
    return replace.mock.calls.filter((call) => {
      const pattern = call[0];
      return pattern instanceof RegExp && pattern.source.startsWith("\\u001b\\]");
    }).length;
  } finally {
    replace.mockRestore();
  }
}

describe("conversation updates", () => {
  it("a live run creates each tool component once", () => {
    const transcript = sampleTranscript(20);
    const { conversation, state } = openConversation([]);
    const record = running();
    for (let count = 1; count <= transcript.length; count++) {
      state.messages = transcript.slice(0, count);
      record.turns++;
      conversation.sync(record);
      conversation.render(WIDTH, HEIGHT);
    }
    expect(state.toolComponents).toBe(20);
  });

  it("an appended transcript draws like one built at once", () => {
    const transcript = sampleTranscript(6);
    const live = openConversation([]);
    const record = running();
    for (let count = 1; count <= transcript.length; count++) {
      live.state.messages = transcript.slice(0, count);
      record.turns++;
      live.conversation.sync(record);
      live.conversation.render(WIDTH, HEIGHT);
    }
    const whole = openConversation(transcript);
    whole.conversation.sync(running());
    expect(allLines(live.conversation)).toStrictEqual(allLines(whole.conversation));
  });

  it("a tool result reaches the call drawn before it", () => {
    const transcript = sampleTranscript(1);
    const { conversation, state } = openConversation(transcript.slice(0, 2));
    const record = running();
    conversation.sync(record);
    expect(allLines(conversation).some((line) => line.includes("probe f1.ts"))).toBeTruthy();
    expect(allLines(conversation).some((line) => line.includes("contents of f1.ts"))).toBeFalsy();

    state.messages = transcript;
    record.toolUses++;
    conversation.sync(record);
    expect(allLines(conversation).some((line) => line.includes("contents of f1.ts"))).toBeTruthy();
    expect(state.toolComponents).toBe(1);
    expect(state.resultsDrawn).toBeGreaterThan(0);
  });

  it("a new run, compaction, or a replaced message rebuilds everything", () => {
    const transcript = sampleTranscript(4);
    const { conversation, state } = openConversation(transcript);
    const record = running();
    conversation.sync(record);
    expect(state.toolComponents).toBe(4);

    // A new run of the same agent.
    record.run = 2;
    conversation.sync(record);
    expect(state.toolComponents).toBe(8);

    // Compaction leaves fewer messages.
    state.messages = sampleTranscript(2, 1000);
    record.turns++;
    conversation.sync(record);
    expect(state.toolComponents).toBe(10);
    expect(allLines(conversation).some((line) => line.includes("probe f2.ts"))).toBeTruthy();
    expect(allLines(conversation).some((line) => line.includes("probe f3.ts"))).toBeFalsy();

    // As many messages again, but not the ones that were drawn.
    state.messages = sampleTranscript(3, 2000);
    record.turns++;
    conversation.sync(record);
    expect(state.toolComponents).toBe(13);
  });

  it("a saved copy of the drawn messages only adds what is new", () => {
    const transcript = sampleTranscript(3);
    const { conversation, state } = openConversation(transcript.slice(0, 5));
    const record = running();
    conversation.sync(record);
    // The finished agent's conversation is read from its file: equal messages, new objects.
    state.messages = structuredClone(transcript);
    record.status = "completed";
    conversation.sync(record);
    expect(state.toolComponents).toBe(3);
  });

  it("tool calls keep their expanded state when messages arrive", () => {
    const transcript = sampleTranscript(2);
    const { conversation, state } = openConversation(transcript.slice(0, 3));
    const record = running();
    conversation.sync(record);
    conversation.toggleAllTools();
    const expanded = allLines(conversation);
    state.messages = transcript;
    record.turns++;
    conversation.sync(record);
    const whole = openConversation(transcript);
    whole.conversation.sync(running());
    whole.conversation.toggleAllTools();
    expect(allLines(conversation).slice(0, expanded.length)).toStrictEqual(expanded);
    expect(allLines(conversation)).toStrictEqual(allLines(whole.conversation));
  });
});

describe("conversation rendering work", () => {
  it("frames with nothing new clean no lines", () => {
    const { conversation } = openConversation(sampleTranscript(10));
    conversation.sync(running());
    const first = oscCleanups(() => conversation.render(WIDTH, HEIGHT));
    expect(first).toBeGreaterThan(0);
    expect(
      oscCleanups(() => {
        for (let frame = 0; frame < 5; frame++) conversation.render(WIDTH, HEIGHT);
      }),
    ).toBe(0);
  });

  it("a new message cleans only its own lines", () => {
    const transcript = sampleTranscript(10);
    const { conversation, state } = openConversation(transcript.slice(0, -1));
    const record = running();
    conversation.sync(record);
    const all = oscCleanups(() => conversation.render(WIDTH, HEIGHT));
    state.messages = [
      ...transcript.slice(0, -1),
      { role: "user", content: "One more thing.", timestamp: 99_999 },
    ];
    record.turns++;
    conversation.sync(record);
    const added = oscCleanups(() => conversation.render(WIDTH, HEIGHT));
    expect(added).toBeGreaterThan(0);
    expect(added, `${added} lines cleaned of ${all}`).toBeLessThan(all / 4);
  });
});

describe("saved conversation loading", () => {
  it("shows a loading line until the transcript is read", () => {
    const { conversation, state } = openConversation(undefined);
    const record = sampleRecord();
    conversation.sync(record);
    expect(allLines(conversation)[0] ?? "").toMatch(/Loading conversation…/);

    state.messages = sampleTranscript(1);
    conversation.sync(record);
    expect(allLines(conversation).some((line) => line.includes("probe f1.ts"))).toBeTruthy();
  });

  it("keeps what it shows of a run while the saved copy is read", () => {
    const transcript = sampleTranscript(2);
    const { conversation, state } = openConversation(transcript);
    const record = running();
    conversation.sync(record);
    const shown = allLines(conversation);
    state.messages = undefined;
    record.status = "completed";
    conversation.sync(record);
    expect(allLines(conversation)).toStrictEqual(shown);
  });
});
