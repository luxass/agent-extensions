import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { initTheme } from "@earendil-works/pi-coding-agent";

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
  test("shows the status, counters, and the first line of words", () => {
    const { body } = card(sampleRecord({ result: sampleAnswer() }));
    assert.deepEqual(plain(body.render(WIDTH)), [
      "✓ completed · ↻4 · 7 tool uses · 16.3k tokens (12%) · 2m 04s",
      "  Finding 1: the **session token** in `auth/0.ts` is checked twice. (ctrl+o to expand)",
    ]);
  });

  test("returns the same lines on later frames without styling anything", () => {
    const { body, counter } = card(sampleRecord({ result: sampleAnswer() }));
    const first = body.render(WIDTH);
    counter.reset();
    for (let frame = 0; frame < 20; frame++) assert.equal(body.render(WIDTH), first);
    assert.equal(counter.calls(), 0);
  });

  test("an expanded card returns the same lines until it is invalidated", () => {
    const { body, counter } = card(sampleRecord({ result: sampleAnswer() }), true);
    const first = body.render(WIDTH);
    assert.ok(first.length > 40);
    counter.reset();
    assert.equal(body.render(WIDTH), first);
    assert.equal(counter.calls(), 0);

    body.invalidate();
    const redrawn = body.render(WIDTH);
    assert.notEqual(redrawn, first);
    assert.deepEqual(redrawn, first);
  });

  test("draws again when the width or the answer changes", () => {
    const record = sampleRecord({ result: "Short answer." });
    const { body } = card(record);
    const first = body.render(WIDTH);
    const narrow = body.render(30);
    assert.notEqual(narrow, first);
    assert.equal(plain(narrow)[1], "  Short answer.");

    record.result = "";
    record.error = "The model request failed.";
    record.status = "failed";
    assert.deepEqual(plain(body.render(30)), [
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
    mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1, 9, 0, 2) });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  test("reuses its lines until the spinner moves", () => {
    const { body, counter } = runningCard();
    const first = body.render(WIDTH);
    counter.reset();
    mock.timers.tick(10);
    assert.equal(body.render(WIDTH), first);
    assert.equal(counter.calls(), 0);

    mock.timers.tick(80);
    const next = body.render(WIDTH);
    assert.notEqual(next, first);
    assert.notEqual(next[0], first[0]);
  });

  test("draws again when the activity or counters change", () => {
    const { record, body } = runningCard();
    const first = body.render(WIDTH);
    record.activity = "grep token";
    const second = body.render(WIDTH);
    assert.notEqual(second, first);
    assert.match(plain(second)[0] ?? "", /grep token/);

    record.toolUses++;
    const third = body.render(WIDTH);
    assert.notEqual(third, second);
    assert.match(plain(third)[0] ?? "", /8 tool uses/);
  });

  test("a foreground agent offers Ctrl+B once it has run for a while", () => {
    const { record, body } = runningCard();
    record.background = false;
    assert.equal(body.render(WIDTH).length, 1);
    mock.timers.tick(3000);
    assert.deepEqual(plain(body.render(WIDTH)).slice(1), ["  (ctrl+b to run in background)"]);
  });
});
