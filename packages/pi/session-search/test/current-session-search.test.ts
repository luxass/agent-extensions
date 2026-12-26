import { describe, expect, it } from "vitest";

import { CurrentSessionSearcher } from "../src/current-session-search.ts";
import { assistantEntry, atTime, shellEntry, toolResultEntry, userEntry } from "./fixtures.ts";

/**
 * A session with two branches below u1:
 *   u1 ─ a1 ─ u2 ─ a2 ─ r2      (old branch)
 *          └─ u3 ─ a3            (active branch)
 * plus a shell command s1 after a3.
 */
function branchedSession(): CurrentSessionSearcher {
  const entries = [
    userEntry("u1", null, "Set up the deploy pipeline"),
    assistantEntry("a1", "u1", "Sure, starting with the pipeline config."),
    userEntry("u2", "a1", "Use GitHub Actions for deploy"),
    assistantEntry("a2", "u2", "Writing the workflow.", [
      { name: "write", arguments: { path: ".github/deploy.yml", content: "on: push" } },
    ]),
    toolResultEntry("r2", "a2", "write", "Wrote .github/deploy.yml"),
    userEntry("u3", "a1", "Actually use a Makefile to deploy"),
    assistantEntry("a3", "u3", "Makefile target added."),
    shellEntry("s1", "a3", "make deploy", "deployed ok"),
  ];
  const active = new Set(["u1", "a1", "u3", "a3", "s1"]);
  return new CurrentSessionSearcher({
    sessionFile: "/tmp/session.jsonl",
    sessionId: "session-1",
    cwd: "/work/project",
    entries,
    activeEntryIds: active,
  });
}

describe("CurrentSessionSearcher", () => {
  it("returns hits from all branches newest first and marks the active branch", () => {
    const outcome = branchedSession().search("deploy", "all");
    const byId = new Map(outcome.hits.map((hit) => [`${hit.entryId}:${hit.part}`, hit]));
    expect(outcome.fuzzy).toBe(false);
    expect(byId.get("u2:0")?.onActiveBranch).toBe(false);
    expect(byId.get("u3:0")?.onActiveBranch).toBe(true);
    expect(byId.get("a2:1")?.kind).toBe("toolCall");
    expect(byId.get("r2:0")?.toolName).toBe("write");
    const timestamps = outcome.hits.map((hit) => hit.timestamp);
    expect(timestamps).toStrictEqual(timestamps.toSorted((left, right) => right - left));
    expect(outcome.hits[0]?.entryId).toBe("s1");
  });

  it("applies the role filter and role prefixes", () => {
    const searcher = branchedSession();
    expect(entryIds(searcher.search("deploy", "user"))).toStrictEqual(["s1", "u3", "u2", "u1"]);
    expect(
      searcher
        .search("deploy", "tools")
        .hits.map((hit) => hit.kind)
        .toSorted(),
    ).toStrictEqual(["toolCall", "toolResult"]);
    expect(entryIds(searcher.search("tr:write deploy", "all"))).toStrictEqual(["r2"]);
    expect(entryIds(searcher.search("a: makefile", "all"))).toStrictEqual(["a3"]);
  });

  it("requires all terms and honors smart case", () => {
    const searcher = branchedSession();
    expect(entryIds(searcher.search("deploy makefile", "all"))).toStrictEqual(["u3"]);
    const exact = searcher.search("Makefile", "all");
    expect(exact.fuzzy).toBe(false);
    expect(exact.total).toBe(2);
    expect(searcher.search("MAKEFILE", "all").fuzzy).toBe(true);
  });

  it("falls back to fuzzy matching on the start of each message", () => {
    const text = "Set up the deploy pipeline";
    const searcher = new CurrentSessionSearcher({
      sessionFile: undefined,
      sessionId: "prefix",
      cwd: "/work",
      entries: [
        userEntry("u1", null, text),
        userEntry("u2", "u1", `${"filler ".repeat(100)}${text}`),
      ],
      activeEntryIds: new Set(["u1", "u2"]),
    });
    const outcome = searcher.search("stp dply", "all");
    expect(outcome.fuzzy).toBe(true);
    expect(entryIds(outcome)).toStrictEqual(["u1"]);
    expect(outcome.hits.every((hit) => hit.fuzzy)).toBeTruthy();
  });

  it("lists everything for an empty query", () => {
    const searcher = branchedSession();
    const outcome = searcher.search("", "all");
    expect(outcome.hits).toHaveLength(9);
    expect(outcome.total).toBe(searcher.size);
    expect(outcome.fuzzy).toBe(false);
  });

  it("limits returned hits but reports the full count", () => {
    const outcome = branchedSession().search("deploy", "all", 2);
    expect(entryIds(outcome)).toStrictEqual(["s1", "u3"]);
    expect(outcome.total).toBe(6);
  });
});

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-10T12:00:00.000Z");

/** Messages one hour, one day, three days, and two weeks before NOW. */
function datedSession(sessionName?: string): CurrentSessionSearcher {
  const entries = [
    atTime(userEntry("weeks", null, "deploy two weeks ago"), NOW - 14 * 24 * HOUR),
    atTime(userEntry("days", "weeks", "deploy three days ago"), NOW - 3 * 24 * HOUR),
    atTime(userEntry("day", "days", "deploy one day ago"), NOW - 24 * HOUR),
    atTime(userEntry("hour", "day", "deploy one hour ago"), NOW - HOUR),
  ];
  const snapshot = {
    sessionFile: "/tmp/dated.jsonl",
    sessionId: "dated",
    cwd: "/work/dated",
    entries,
    activeEntryIds: new Set(["weeks", "days", "day", "hour"]),
  };
  return new CurrentSessionSearcher(
    sessionName === undefined ? snapshot : { ...snapshot, sessionName },
  );
}

function entryIds(outcome: { hits: Array<{ entryId: string }> }): string[] {
  return outcome.hits.map((hit) => hit.entryId);
}

describe("CurrentSessionSearcher filters", () => {
  it("counts pinned entries before limiting hits and combines pins with other filters", () => {
    const searcher = datedSession();
    const pins = new Set(["day", "weeks"]);
    const outcome = searcher.search("is:pinned", "all", 1, NOW, pins);
    expect(outcome.total).toBe(2);
    expect(entryIds(outcome)).toStrictEqual(["day"]);
    expect(
      entryIds(searcher.search("u:deploy is:pinned since:2d", "all", 500, NOW, pins)),
    ).toStrictEqual(["day"]);
    expect(searcher.search("deploy", "all", 500, NOW, pins).total).toBe(4);
  });

  it("restricts fuzzy matches to pinned entries before limiting hits", () => {
    const pins = new Set(["weeks"]);
    const outcome = datedSession().search("is:pinned dply", "all", 1, NOW, pins);
    expect(outcome.fuzzy).toBe(true);
    expect(outcome.total).toBe(1);
    expect(entryIds(outcome)).toStrictEqual(["weeks"]);
  });

  it("distinguishes no pin support from an empty set and keeps /find-all literal", () => {
    const searcher = new CurrentSessionSearcher({
      sessionFile: undefined,
      sessionId: "literal",
      cwd: "/work",
      entries: [userEntry("u1", null, "try is:pinned"), userEntry("u2", "u1", "other text")],
      activeEntryIds: new Set(["u1", "u2"]),
    });
    const pins = new Set<string>();
    expect(entryIds(searcher.search("is:pinned", "all"))).toStrictEqual(["u1"]);
    expect(entryIds(searcher.search("is:pinned", "all", 10, NOW, pins))).toStrictEqual([]);
    expect(entryIds(searcher.search('"is:pinned"', "all", 10, NOW, pins))).toStrictEqual(["u1"]);
    expect(entryIds(searcher.searchForAllSessions("is:pinned", "all", 10))).toStrictEqual(["u1"]);
  });

  it("keeps messages since a relative time, counted back from the given now", () => {
    const searcher = datedSession();
    expect(entryIds(searcher.search("deploy since:1d", "all", 500, NOW))).toStrictEqual([
      "hour",
      "day",
    ]);
    expect(entryIds(searcher.search("deploy since:3h", "all", 500, NOW))).toStrictEqual(["hour"]);
    expect(entryIds(searcher.search("deploy since:1w", "all", 500, NOW))).toStrictEqual([
      "hour",
      "day",
      "days",
    ]);
  });

  it("keeps messages until a relative time or a date", () => {
    const searcher = datedSession();
    expect(entryIds(searcher.search("deploy until:1d", "all", 500, NOW))).toStrictEqual([
      "days",
      "weeks",
    ]);
    // NOW is 12:00 UTC, so these dates fall between the same messages in every time zone.
    expect(entryIds(searcher.search("until:2026-11-05", "all", 500, NOW))).toStrictEqual(["weeks"]);
    expect(entryIds(searcher.search("since:2026-11-09", "all", 500, NOW))).toStrictEqual([
      "hour",
      "day",
    ]);
    expect(
      entryIds(searcher.search("since:1w until:2d", "all", 500, NOW)),
      "since and until combine",
    ).toStrictEqual(["days"]);
  });

  it("lists matching messages newest first when the query has only filters", () => {
    const outcome = datedSession("Deploy notes").search("since:2d name:deploy", "all", 500, NOW);
    expect(entryIds(outcome)).toStrictEqual(["hour", "day"]);
    expect(outcome.fuzzy).toBe(false);
  });

  it("ignores an invalid time filter instead of matching nothing", () => {
    const outcome = datedSession().search("three since:soon", "all", 500, NOW);
    expect(entryIds(outcome)).toStrictEqual(["days"]);
  });

  it("keeps every message or none by the session name", () => {
    const named = datedSession("Auth refactor");
    expect(named.search("name:auth", "all", 500, NOW).total).toBe(4);
    expect(named.search('name:"auth refactor" deploy', "all", 500, NOW).total).toBe(4);
    expect(named.search("title:Auth", "all", 500, NOW).total).toBe(4);
    expect(named.search("name:AUTH", "all", 500, NOW).total, "uppercase is exact").toBe(0);
    expect(named.search("name:billing", "all", 500, NOW).total).toBe(0);
    expect(datedSession().search("name:auth", "all", 500, NOW).total, "no name").toBe(0);
  });

  it("applies filters to the fuzzy fallback too", () => {
    const searcher = datedSession("Auth refactor");
    const fuzzy = searcher.search("dply since:2d", "all", 500, NOW);
    expect(fuzzy.fuzzy).toBe(true);
    expect(entryIds(fuzzy)).toStrictEqual(["hour", "day"]);
    expect(searcher.search("dply name:billing", "all", 500, NOW).total).toBe(0);
  });
});

describe("CurrentSessionSearcher.searchForAllSessions", () => {
  it("applies since:, until:, and name: like the index", () => {
    const named = datedSession("Deploy notes");
    expect(entryIds(named.searchForAllSessions("deploy since:2d", "all", 20, NOW))).toStrictEqual([
      "hour",
      "day",
    ]);
    expect(entryIds(named.searchForAllSessions("deploy until:2d", "all", 20, NOW))).toStrictEqual([
      "days",
      "weeks",
    ]);
    expect(named.searchForAllSessions("deploy name:billing", "all", 20, NOW).hits).toHaveLength(0);
    expect(named.searchForAllSessions("deploy name:deploy", "all", 20, NOW).hits).toHaveLength(4);
  });

  it("caps the hits per session and says when there are more", () => {
    const searcher = branchedSession();
    const total = searcher.search("deploy", "all").total;
    const capped = searcher.searchForAllSessions("deploy", "all", 2);
    expect(capped.hits).toHaveLength(2);
    expect(capped.hasMore).toBe(true);
    expect(capped.hits.map((hit) => hit.entryId)).toStrictEqual(
      searcher
        .search("deploy", "all")
        .hits.slice(0, 2)
        .map((hit) => hit.entryId),
    );
    const exact = searcher.searchForAllSessions("deploy", "all", total);
    expect(exact.hits.length).toBe(total);
    expect(exact.hasMore).toBe(false);
  });

  it("checks cwd: against the session folder", () => {
    const searcher = branchedSession();
    expect(searcher.searchForAllSessions("deploy cwd:elsewhere", "all", 20).hits).toHaveLength(0);
    expect(
      searcher.searchForAllSessions("deploy cwd:project", "all", 20).hits.length,
    ).toBeGreaterThan(0);
  });

  it("applies the role filter and never falls back to fuzzy matches", () => {
    const searcher = branchedSession();
    const users = searcher.searchForAllSessions("deploy", "user", 20);
    expect(entryIds(users)).toStrictEqual(["s1", "u3", "u2", "u1"]);
    expect(searcher.searchForAllSessions("stp dply", "all", 20).hits).toHaveLength(0);
  });

  it("identifies its hits by file, or by id when the session has no file", () => {
    const saved = branchedSession();
    expect(saved.sessionKey).toBe("/tmp/session.jsonl");
    expect(
      saved.isSameSession({ sessionFile: "/tmp/session.jsonl", sessionId: "other" }),
    ).toBeTruthy();
    expect(
      saved.isSameSession({ sessionFile: "/tmp/other.jsonl", sessionId: "session-1" }),
    ).toBeFalsy();

    const unsaved = new CurrentSessionSearcher({
      sessionFile: undefined,
      sessionId: "session-2",
      cwd: "/work",
      entries: [userEntry("u1", null, "hello")],
      activeEntryIds: new Set(["u1"]),
    });
    expect(unsaved.sessionKey).toBe("session-2");
    expect(unsaved.isSameSession({ sessionFile: undefined, sessionId: "session-2" })).toBeTruthy();
    expect(
      unsaved.isSameSession({ sessionFile: "/tmp/x.jsonl", sessionId: "session-2" }),
    ).toBeTruthy();
    expect(unsaved.isSameSession({ sessionFile: undefined, sessionId: "session-3" })).toBeFalsy();
  });
});
