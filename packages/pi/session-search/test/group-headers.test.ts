import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { sessionGroupHeaderText } from "../src/display-text.ts";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const THREE_HOURS_AGO = NOW - 3 * 60 * 60 * 1000;

describe("sessionGroupHeaderText", () => {
  const header = {
    label: "~/work/projects/very-long-project-name/packages/app",
    hitCount: 20,
    capped: true,
    newestTimestamp: THREE_HOURS_AGO,
    isCurrentSession: false,
  };

  it("marks the current session", () => {
    expect(
      sessionGroupHeaderText(
        { ...header, label: "my session", hitCount: 2, capped: false, isCurrentSession: true },
        80,
        NOW,
      ),
    ).toBe("my session · this session · 2 matches · 3h");
  });

  it("leaves out an unknown age", () => {
    expect(sessionGroupHeaderText({ ...header, label: "x", newestTimestamp: 0 }, 80, NOW)).toBe(
      "x · 20+ matches",
    );
  });

  it("cuts the label from the left so the details and the end of the path stay visible", () => {
    const text = sessionGroupHeaderText(header, 40, NOW);
    expect(visibleWidth(text)).toBe(40);
    expect(text.startsWith("…")).toBeTruthy();
    expect(text.endsWith("packages/app · 20+ matches · 3h"), text).toBeTruthy();
  });

  it("never goes past the width", () => {
    for (let width = 1; width <= 60; width += 1) {
      const text = sessionGroupHeaderText({ ...header, isCurrentSession: true }, width, NOW);
      expect(visibleWidth(text), `empty header at width ${width}`).toBeGreaterThan(0);
      expect(
        visibleWidth(text),
        `${JSON.stringify(text)} is wider than ${width}`,
      ).toBeLessThanOrEqual(width);
    }
    expect(sessionGroupHeaderText(header, 0, NOW)).toBe("");
  });

  it("keeps control characters in a session name out of the row", () => {
    const text = sessionGroupHeaderText({ ...header, label: "evil\u001b[2J\nname" }, 80, NOW);
    expect(text).toBe("evil name · 20+ matches · 3h");
  });
});
