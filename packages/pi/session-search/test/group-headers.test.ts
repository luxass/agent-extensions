import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import { groupCountText, sessionGroupHeaderText } from "../src/display-text.ts";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const THREE_HOURS_AGO = NOW - 3 * 60 * 60 * 1000;

describe("groupCountText", () => {
  it("counts matches and marks a capped session with +", () => {
    assert.equal(groupCountText(1, false), "1 match");
    assert.equal(groupCountText(7, false), "7 matches");
    assert.equal(groupCountText(20, true), "20+ matches");
  });
});

describe("sessionGroupHeaderText", () => {
  const header = {
    label: "~/work/projects/very-long-project-name/packages/app",
    hitCount: 20,
    capped: true,
    newestTimestamp: THREE_HOURS_AGO,
    isCurrentSession: false,
  };

  it("shows the label, the count, and the newest hit's age", () => {
    assert.equal(
      sessionGroupHeaderText({ ...header, label: "~/work/app" }, 80, NOW),
      "~/work/app · 20+ matches · 3h",
    );
  });

  it("marks the current session", () => {
    assert.equal(
      sessionGroupHeaderText(
        { ...header, label: "my session", hitCount: 2, capped: false, isCurrentSession: true },
        80,
        NOW,
      ),
      "my session · this session · 2 matches · 3h",
    );
  });

  it("leaves out an unknown age", () => {
    assert.equal(
      sessionGroupHeaderText({ ...header, label: "x", newestTimestamp: 0 }, 80, NOW),
      "x · 20+ matches",
    );
  });

  it("cuts the label from the left so the details and the end of the path stay visible", () => {
    const text = sessionGroupHeaderText(header, 40, NOW);
    assert.equal(visibleWidth(text), 40);
    assert.ok(text.startsWith("…"));
    assert.ok(text.endsWith("packages/app · 20+ matches · 3h"), text);
  });

  it("never goes past the width", () => {
    for (let width = 1; width <= 60; width += 1) {
      const text = sessionGroupHeaderText({ ...header, isCurrentSession: true }, width, NOW);
      assert.ok(visibleWidth(text) <= width, `${JSON.stringify(text)} is wider than ${width}`);
    }
    assert.equal(sessionGroupHeaderText(header, 0, NOW), "");
  });

  it("keeps control characters in a session name out of the row", () => {
    const text = sessionGroupHeaderText({ ...header, label: "evil\u001b[2J\nname" }, 80, NOW);
    assert.equal(text, "evil name · 20+ matches · 3h");
  });
});
