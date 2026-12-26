import { initTheme } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SubagentRecord } from "../src/manager.ts";
import { AgentCardBody } from "../src/ui/agent-card.ts";
import { countingTheme, sampleAnswer, sampleRecord } from "./fixtures.ts";

// Expanded cards draw Markdown with Pi's theme.
initTheme("dark");

const WIDTH = 100;
const HINT = "ctrl+o to expand";

function plain(lines: readonly string[]): string[] {
  // oxlint-disable-next-line no-control-regex -- the test strips the fake theme's SGR codes.
  return lines.map((line) => line.replace(/\u001b\[[0-9;]*m/g, ""));
}

function card(record: SubagentRecord, expanded = false) {
  const counter = countingTheme();
  const body = new AgentCardBody(() => record, counter.theme, expanded, HINT);
  return { body, counter };
}

describe("finished agent card", () => {
  it("shows the status, counters, and the first line of words", () => {
    const { body } = card(sampleRecord({ result: sampleAnswer() }));
    expect(plain(body.render(WIDTH))).toStrictEqual([
      "✓ completed · ↻4 · 7 tool uses · 16.3k tokens (12%) · 2m 04s",
      "  Finding 1: the **session token** in `auth/0.ts` is checked twice. (ctrl+o to expand)",
    ]);
  });

  it("returns the same lines on later frames without styling anything", () => {
    const { body, counter } = card(sampleRecord({ result: sampleAnswer() }));
    const first = body.render(WIDTH);
    counter.reset();
    for (let frame = 0; frame < 20; frame++) expect(body.render(WIDTH)).toBe(first);
    expect(counter.calls()).toBe(0);
  });

  it("an expanded card returns the same lines until it is invalidated", () => {
    const { body, counter } = card(sampleRecord({ result: sampleAnswer() }), true);
    const first = body.render(WIDTH);
    expect(first.length).toBeGreaterThan(40);
    counter.reset();
    expect(body.render(WIDTH)).toBe(first);
    expect(counter.calls()).toBe(0);

    body.invalidate();
    const redrawn = body.render(WIDTH);
    expect(redrawn).not.toBe(first);
    expect(redrawn).toStrictEqual(first);
  });

  it("draws again when the width or the answer changes", () => {
    const record = sampleRecord({ result: "Short answer." });
    const { body } = card(record);
    const first = body.render(WIDTH);
    const narrow = body.render(30);
    expect(narrow).not.toBe(first);
    expect(plain(narrow)[1]).toBe("  Short answer.");

    record.result = "";
    record.error = "The model request failed.";
    record.status = "failed";
    expect(plain(body.render(30))).toStrictEqual([
      "✗ failed · ↻4 · 7 tool uses ·…",
      "  The model request failed.",
    ]);
  });
});

/** A background agent that started now. Call it after the clock is mocked. */
function runningCard() {
  const record = sampleRecord({
    status: "running",
    background: true,
    activity: "read src/auth.ts",
    startedAt: Date.now(),
    endedAt: undefined,
  });
  return { record, ...card(record) };
}

describe("working agent card", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 1, 9, 0, 2) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reuses its lines until the spinner moves", () => {
    const { body, counter } = runningCard();
    const first = body.render(WIDTH);
    counter.reset();
    vi.advanceTimersByTime(10);
    expect(body.render(WIDTH)).toBe(first);
    expect(counter.calls()).toBe(0);

    vi.advanceTimersByTime(80);
    const next = body.render(WIDTH);
    expect(next).not.toBe(first);
    expect(next[0]).not.toBe(first[0]);
  });

  it("draws again when the activity or counters change", () => {
    const { record, body } = runningCard();
    const first = body.render(WIDTH);
    record.activity = "grep token";
    const second = body.render(WIDTH);
    expect(second).not.toBe(first);
    expect(plain(second)[0] ?? "").toMatch(/grep token/);

    record.toolUses++;
    const third = body.render(WIDTH);
    expect(third).not.toBe(second);
    expect(plain(third)[0] ?? "").toMatch(/8 tool uses/);
  });

  it("a foreground agent offers Ctrl+B once it has run for a while", () => {
    const { record, body } = runningCard();
    record.background = false;
    expect(body.render(WIDTH)).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(plain(body.render(WIDTH)).slice(1)).toStrictEqual(["  (ctrl+b to run in background)"]);
  });
});
