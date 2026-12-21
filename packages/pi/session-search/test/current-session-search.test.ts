import assert from "node:assert/strict";
import { describe, it } from "node:test";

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
  it("searches every branch and marks hits off the active branch", () => {
    const outcome = branchedSession().search("deploy", "all");
    const byId = new Map(outcome.hits.map((hit) => [`${hit.entryId}:${hit.part}`, hit]));
    assert.equal(outcome.fuzzy, false);
    assert.ok(byId.has("u2:0"));
    assert.ok(byId.has("u3:0"));
    assert.equal(byId.get("u2:0")?.onActiveBranch, false);
    assert.equal(byId.get("u3:0")?.onActiveBranch, true);
    assert.equal(byId.get("a2:1")?.kind, "toolCall");
    assert.equal(byId.get("r2:0")?.toolName, "write");
  });

  it("returns the newest hits first", () => {
    const outcome = branchedSession().search("deploy", "all");
    const timestamps = outcome.hits.map((hit) => hit.timestamp);
    assert.deepEqual(
      timestamps,
      timestamps.toSorted((left, right) => right - left),
    );
    assert.equal(outcome.hits[0]?.entryId, "s1");
  });

  it("applies the role filter and role prefixes", () => {
    const searcher = branchedSession();
    assert.deepEqual(
      searcher.search("deploy", "user").hits.map((hit) => hit.entryId),
      ["s1", "u3", "u2", "u1"],
    );
    assert.deepEqual(
      searcher
        .search("deploy", "tools")
        .hits.map((hit) => hit.kind)
        .toSorted(),
      ["toolCall", "toolResult"],
    );
    assert.deepEqual(
      searcher.search("tr:write deploy", "all").hits.map((hit) => hit.entryId),
      ["r2"],
    );
    assert.deepEqual(
      searcher.search("a: makefile", "all").hits.map((hit) => hit.entryId),
      ["a3"],
    );
  });

  it("requires all terms and honors smart case", () => {
    const searcher = branchedSession();
    assert.deepEqual(
      searcher.search("makefile deploy", "all").hits.map((hit) => hit.entryId),
      ["u3"],
    );
    assert.equal(searcher.search("Makefile", "all").total, 2);
    assert.equal(searcher.search("MAKEFILE", "all").fuzzy, true);
  });

  it("falls back to fuzzy matching on the start of each message", () => {
    const outcome = branchedSession().search("stp dply", "all");
    assert.equal(outcome.fuzzy, true);
    assert.equal(outcome.hits[0]?.entryId, "u1");
    assert.ok(outcome.hits.every((hit) => hit.fuzzy));
  });

  it("lists everything for an empty query", () => {
    const searcher = branchedSession();
    const outcome = searcher.search("", "all");
    assert.equal(outcome.total, searcher.size);
    assert.equal(outcome.fuzzy, false);
  });

  it("limits returned hits but reports the full count", () => {
    const outcome = branchedSession().search("deploy", "all", 2);
    assert.equal(outcome.hits.length, 2);
    assert.ok(outcome.total > 2);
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
    assert.equal(outcome.total, 2);
    assert.deepEqual(entryIds(outcome), ["day"]);
    assert.deepEqual(
      entryIds(searcher.search("u:deploy is:pinned since:2d", "all", 500, NOW, pins)),
      ["day"],
    );
    assert.equal(searcher.search("deploy", "all", 500, NOW, pins).total, 4);
  });

  it("restricts fuzzy matches to pinned entries before limiting hits", () => {
    const pins = new Set(["weeks"]);
    const outcome = datedSession().search("is:pinned dply", "all", 1, NOW, pins);
    assert.equal(outcome.fuzzy, true);
    assert.equal(outcome.total, 1);
    assert.deepEqual(entryIds(outcome), ["weeks"]);
  });

  it("distinguishes no pin support from an empty set and keeps /find-all literal", () => {
    const searcher = new CurrentSessionSearcher({
      sessionFile: undefined,
      sessionId: "literal",
      cwd: "/work",
      entries: [userEntry("u1", null, "try is:pinned")],
      activeEntryIds: new Set(["u1"]),
    });
    const pins = new Set<string>();
    assert.deepEqual(entryIds(searcher.search("is:pinned", "all")), ["u1"]);
    assert.deepEqual(entryIds(searcher.search("is:pinned", "all", 10, NOW, pins)), []);
    assert.deepEqual(entryIds(searcher.search('"is:pinned"', "all", 10, NOW, pins)), ["u1"]);
    assert.deepEqual(entryIds(searcher.searchForAllSessions("is:pinned", "all", 10)), ["u1"]);
  });

  it("keeps messages since a relative time, counted back from the given now", () => {
    const searcher = datedSession();
    assert.deepEqual(entryIds(searcher.search("deploy since:2d", "all", 500, NOW)), [
      "hour",
      "day",
    ]);
    assert.deepEqual(entryIds(searcher.search("deploy since:3h", "all", 500, NOW)), ["hour"]);
    assert.deepEqual(entryIds(searcher.search("deploy since:1w", "all", 500, NOW)), [
      "hour",
      "day",
      "days",
    ]);
  });

  it("keeps messages until a relative time or a date", () => {
    const searcher = datedSession();
    assert.deepEqual(entryIds(searcher.search("deploy until:2d", "all", 500, NOW)), [
      "days",
      "weeks",
    ]);
    // NOW is 12:00 UTC, so these dates fall between the same messages in every time zone.
    assert.deepEqual(entryIds(searcher.search("until:2026-11-05", "all", 500, NOW)), ["weeks"]);
    assert.deepEqual(entryIds(searcher.search("since:2026-11-09", "all", 500, NOW)), [
      "hour",
      "day",
    ]);
    assert.deepEqual(
      entryIds(searcher.search("since:1w until:2d", "all", 500, NOW)),
      ["days"],
      "since and until combine",
    );
  });

  it("lists matching messages newest first when the query has only filters", () => {
    const outcome = datedSession("Deploy notes").search("since:2d name:deploy", "all", 500, NOW);
    assert.deepEqual(entryIds(outcome), ["hour", "day"]);
    assert.equal(outcome.fuzzy, false);
  });

  it("ignores an invalid time filter instead of matching nothing", () => {
    assert.equal(datedSession().search("deploy since:soon", "all", 500, NOW).total, 4);
  });

  it("keeps every message or none by the session name", () => {
    const named = datedSession("Auth refactor");
    assert.equal(named.search("name:auth", "all", 500, NOW).total, 4);
    assert.equal(named.search('name:"auth refactor" deploy', "all", 500, NOW).total, 4);
    assert.equal(named.search("title:Auth", "all", 500, NOW).total, 4);
    assert.equal(named.search("name:AUTH", "all", 500, NOW).total, 0, "uppercase is exact");
    assert.equal(named.search("name:billing", "all", 500, NOW).total, 0);
    assert.equal(datedSession().search("name:auth", "all", 500, NOW).total, 0, "no name");
  });

  it("applies filters to the fuzzy fallback too", () => {
    const searcher = datedSession("Auth refactor");
    const fuzzy = searcher.search("dply since:2d", "all", 500, NOW);
    assert.equal(fuzzy.fuzzy, true);
    assert.deepEqual(entryIds(fuzzy), ["hour", "day"]);
    assert.equal(searcher.search("dply name:billing", "all", 500, NOW).total, 0);
  });
});

describe("CurrentSessionSearcher.searchForAllSessions", () => {
  it("applies since:, until:, and name: like the index", () => {
    const named = datedSession("Deploy notes");
    assert.deepEqual(entryIds(named.searchForAllSessions("deploy since:2d", "all", 20, NOW)), [
      "hour",
      "day",
    ]);
    assert.deepEqual(entryIds(named.searchForAllSessions("deploy until:2d", "all", 20, NOW)), [
      "days",
      "weeks",
    ]);
    assert.equal(named.searchForAllSessions("deploy name:billing", "all", 20, NOW).hits.length, 0);
    assert.equal(named.searchForAllSessions("deploy name:deploy", "all", 20, NOW).hits.length, 4);
  });

  it("caps the hits per session and says when there are more", () => {
    const searcher = branchedSession();
    const total = searcher.search("deploy", "all").total;
    const capped = searcher.searchForAllSessions("deploy", "all", 2);
    assert.equal(capped.hits.length, 2);
    assert.equal(capped.hasMore, true);
    assert.deepEqual(
      capped.hits.map((hit) => hit.entryId),
      searcher
        .search("deploy", "all")
        .hits.slice(0, 2)
        .map((hit) => hit.entryId),
    );
    const exact = searcher.searchForAllSessions("deploy", "all", total);
    assert.equal(exact.hits.length, total);
    assert.equal(exact.hasMore, false);
  });

  it("checks cwd: against the session folder", () => {
    const searcher = branchedSession();
    assert.equal(searcher.searchForAllSessions("deploy cwd:elsewhere", "all", 20).hits.length, 0);
    assert.ok(searcher.searchForAllSessions("deploy cwd:project", "all", 20).hits.length > 0);
  });

  it("applies the role filter and never falls back to fuzzy matches", () => {
    const searcher = branchedSession();
    const users = searcher.searchForAllSessions("deploy", "user", 20).hits;
    assert.ok(users.length > 0);
    assert.ok(users.every((hit) => hit.kind === "user" || hit.kind === "shell"));
    assert.equal(searcher.searchForAllSessions("stp dply", "all", 20).hits.length, 0);
  });

  it("identifies its hits by file, or by id when the session has no file", () => {
    const saved = branchedSession();
    assert.equal(saved.sessionKey, "/tmp/session.jsonl");
    assert.ok(saved.isSameSession({ sessionFile: "/tmp/session.jsonl", sessionId: "other" }));
    assert.ok(!saved.isSameSession({ sessionFile: "/tmp/other.jsonl", sessionId: "session-1" }));

    const unsaved = new CurrentSessionSearcher({
      sessionFile: undefined,
      sessionId: "session-2",
      cwd: "/work",
      entries: [userEntry("u1", null, "hello")],
      activeEntryIds: new Set(["u1"]),
    });
    assert.equal(unsaved.sessionKey, "session-2");
    assert.ok(unsaved.isSameSession({ sessionFile: undefined, sessionId: "session-2" }));
    assert.ok(unsaved.isSameSession({ sessionFile: "/tmp/x.jsonl", sessionId: "session-2" }));
    assert.ok(!unsaved.isSameSession({ sessionFile: undefined, sessionId: "session-3" }));
  });
});
