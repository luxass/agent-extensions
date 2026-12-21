import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  findTermRanges,
  foldForIndex,
  isEmptyQuery,
  matchesItem,
  inTimeRange,
  parseQuery,
  resolveTimeRange,
  sessionNameMatches,
  termPatterns,
  toolNameMatches,
} from "../src/query.ts";

describe("parseQuery", () => {
  it("splits plain words into terms", () => {
    const query = parseQuery("  index   worker ");
    assert.deepEqual(query.terms, ["index", "worker"]);
    assert.equal(query.caseSensitive, false);
    assert.equal(query.kinds, undefined);
  });

  it("keeps a quoted phrase as one literal term", () => {
    assert.deepEqual(parseQuery('"two words" three').terms, ["two words", "three"]);
  });

  it("treats a quoted token with a colon as a literal, not a prefix", () => {
    const query = parseQuery('"a:b"');
    assert.deepEqual(query.terms, ["a:b"]);
    assert.equal(query.kinds, undefined);
  });

  it("turns on case sensitivity only when a term has an uppercase letter", () => {
    assert.equal(parseQuery("readme").caseSensitive, false);
    assert.equal(parseQuery("README").caseSensitive, true);
    assert.equal(parseQuery("U:readme").caseSensitive, false);
    assert.equal(parseQuery("t:Bash readme").caseSensitive, false);
  });

  it("reads role prefixes, with and without a value", () => {
    assert.deepEqual(parseQuery("u:").kinds, ["user", "shell"]);
    const user = parseQuery("user:deploy now");
    assert.deepEqual(user.kinds, ["user", "shell"]);
    assert.deepEqual(user.terms, ["deploy", "now"]);
    assert.deepEqual(parseQuery("a:done").kinds, ["assistant"]);
    assert.deepEqual(parseQuery('assistant:"all good"').terms, ["all good"]);
  });

  it("reads tool prefixes and their optional tool name", () => {
    const anyTool = parseQuery("t: error");
    assert.deepEqual(anyTool.kinds, ["toolCall", "toolResult"]);
    assert.equal(anyTool.toolName, undefined);
    assert.deepEqual(anyTool.terms, ["error"]);

    const bash = parseQuery("tool:bash rm");
    assert.equal(bash.toolName, "bash");
    assert.deepEqual(bash.terms, ["rm"]);

    assert.deepEqual(parseQuery("tc:read").kinds, ["toolCall"]);
    assert.deepEqual(parseQuery("call:").kinds, ["toolCall"]);
    assert.deepEqual(parseQuery("tr:bash").kinds, ["toolResult"]);
    assert.deepEqual(parseQuery("result:").kinds, ["toolResult"]);
  });

  it("reads cwd: and leaves unknown prefixes as terms", () => {
    const query = parseQuery("cwd:dots http://example.com");
    assert.equal(query.cwd, "dots");
    assert.deepEqual(query.terms, ["http://example.com"]);
  });

  it("recognizes standalone is:pinned only when enabled", () => {
    const literal = parseQuery("is:pinned");
    assert.deepEqual(literal.terms, ["is:pinned"]);
    assert.equal(literal.pinnedOnly, undefined);

    const pins = parseQuery("is:pinned", true);
    assert.equal(pins.pinnedOnly, true);
    assert.deepEqual(pins.terms, []);
    assert.equal(isEmptyQuery(pins), false);

    const combined = parseQuery("u:deploy is:pinned failed", true);
    assert.equal(combined.pinnedOnly, true);
    assert.deepEqual(combined.kinds, ["user", "shell"]);
    assert.deepEqual(combined.terms, ["deploy", "failed"]);
    assert.equal(combined.fuzzyText, "deploy failed");
  });

  it("keeps quoted and embedded is:pinned tokens literal", () => {
    const query = parseQuery('"is:pinned" is:"pinned" xis:pinned is:pinned!', true);
    assert.equal(query.pinnedOnly, undefined);
    assert.deepEqual(query.terms, ["is:pinned", "is:pinned", "xis:pinned", "is:pinned!"]);
  });

  it("knows when a query is empty", () => {
    assert.equal(isEmptyQuery(parseQuery("")), true);
    assert.equal(isEmptyQuery(parseQuery("u:")), false);
    assert.equal(isEmptyQuery(parseQuery("name:auth")), false);
    assert.equal(isEmptyQuery(parseQuery("since:2d")), false);
    assert.equal(isEmptyQuery(parseQuery("until:2026-11-01")), false);
    assert.equal(isEmptyQuery(parseQuery("since:soon")), true, "an invalid filter is ignored");
  });
});

describe("parseQuery filters: name:, since:, until:", () => {
  const hour = 60 * 60 * 1000;

  it("reads durations in hours, days, and weeks", () => {
    assert.deepEqual(parseQuery("since:3h").since, { type: "ago", milliseconds: 3 * hour });
    assert.deepEqual(parseQuery("since:2d").since, { type: "ago", milliseconds: 48 * hour });
    assert.deepEqual(parseQuery("until:1w").until, { type: "ago", milliseconds: 168 * hour });
    assert.deepEqual(parseQuery("SINCE:2D").since, { type: "ago", milliseconds: 48 * hour });
  });

  it("reads a date as the start of that day in local time", () => {
    const startOfDay = new Date(2026, 10, 1).getTime();
    assert.deepEqual(parseQuery("since:2026-11-01").since, { type: "date", time: startOfDay });
    assert.deepEqual(parseQuery("until:2026-11-01").until, { type: "date", time: startOfDay });
  });

  it("keeps terms and other filters next to time filters", () => {
    const query = parseQuery("deploy since:2d u: until:3h failed");
    assert.deepEqual(query.terms, ["deploy", "failed"]);
    assert.deepEqual(query.kinds, ["user", "shell"]);
    assert.equal(query.since?.type, "ago");
    assert.equal(query.until?.type, "ago");
    assert.equal(query.invalidFilterNotes, undefined);
  });

  it("ignores an invalid time value and explains what it needs", () => {
    for (const value of ["yesterday", "", "2", "2m", "-2d", "1.5d", "2026-02-30", "2026-1-1"]) {
      const query = parseQuery(`retry since:${value}`);
      assert.equal(query.since, undefined, value);
      assert.deepEqual(query.terms, ["retry"], value);
      assert.deepEqual(
        query.invalidFilterNotes,
        ["since: needs a duration like 2d or a date like 2026-11-01"],
        value,
      );
    }
    assert.deepEqual(parseQuery("until:later since:nope").invalidFilterNotes, [
      "until: needs a duration like 2d or a date like 2026-11-01",
      "since: needs a duration like 2d or a date like 2026-11-01",
    ]);
  });

  it("reads name: and its alias title:, with quoted values", () => {
    assert.equal(parseQuery("name:auth retry").name, "auth");
    assert.equal(parseQuery("title:auth").name, "auth");
    const quoted = parseQuery('name:"auth refactor" retry');
    assert.equal(quoted.name, "auth refactor");
    assert.deepEqual(quoted.terms, ["retry"]);
    assert.equal(parseQuery('title:"auth refactor"').name, "auth refactor");
    assert.equal(parseQuery("name:").name, undefined);
    assert.equal(parseQuery("Name:Auth").caseSensitive, false, "the name does not set term case");
  });

  it("treats a quoted filter as a literal term", () => {
    const query = parseQuery('"since:2d" "name:auth"');
    assert.deepEqual(query.terms, ["since:2d", "name:auth"]);
    assert.equal(query.since, undefined);
    assert.equal(query.name, undefined);
  });

  it("resolves relative bounds from the given time", () => {
    const now = Date.parse("2026-11-10T12:00:00.000Z");
    assert.deepEqual(resolveTimeRange(parseQuery("since:2d until:3h"), now), {
      since: now - 48 * hour,
      until: now - 3 * hour,
    });
    assert.deepEqual(resolveTimeRange(parseQuery("since:2026-11-01"), now), {
      since: new Date(2026, 10, 1).getTime(),
    });
    assert.deepEqual(resolveTimeRange(parseQuery("retry"), now), {});
  });

  it("keeps times from since up to, but not including, until", () => {
    const range = { since: 100, until: 200 };
    assert.equal(inTimeRange(99, range), false);
    assert.equal(inTimeRange(100, range), true);
    assert.equal(inTimeRange(199, range), true);
    assert.equal(inTimeRange(200, range), false);
    assert.equal(inTimeRange(0, {}), true);
  });

  it("matches session names with smart case and never matches no name", () => {
    assert.equal(sessionNameMatches("Auth refactor", "auth"), true);
    assert.equal(sessionNameMatches("Auth refactor", "Auth"), true);
    assert.equal(sessionNameMatches("auth refactor", "Auth"), false);
    assert.equal(sessionNameMatches("auth refactor", "h re"), true);
    assert.equal(sessionNameMatches("a.b", "a.b"), true);
    assert.equal(sessionNameMatches("axb", "a.b"), false);
    assert.equal(sessionNameMatches(undefined, "auth"), false);
  });
});

describe("matchesItem", () => {
  const item = { kind: "assistant" as const, text: "The Index Worker runs off the main thread." };

  it("requires every term (AND)", () => {
    assert.equal(matchesItem(item, parseQuery("index thread"), "all"), true);
    assert.equal(matchesItem(item, parseQuery("index missing"), "all"), false);
  });

  it("uses smart case", () => {
    assert.equal(matchesItem(item, parseQuery("index worker"), "all"), true);
    assert.equal(matchesItem(item, parseQuery("Index"), "all"), true);
    assert.equal(matchesItem(item, parseQuery("INDEX"), "all"), false);
  });

  it("matches a quoted phrase literally", () => {
    assert.equal(matchesItem(item, parseQuery('"main thread"'), "all"), true);
    assert.equal(matchesItem(item, parseQuery('"thread main"'), "all"), false);
  });

  it("escapes regular-expression characters", () => {
    const code = { kind: "toolCall" as const, toolName: "bash", text: "bash grep -E 'a.*b' (x)" };
    assert.equal(matchesItem(code, parseQuery("a.*b"), "all"), true);
    assert.equal(matchesItem(code, parseQuery("(x)"), "all"), true);
    assert.equal(matchesItem(code, parseQuery("a.b"), "all"), false);
  });

  it("combines role prefixes with the picker's role filter", () => {
    assert.equal(matchesItem(item, parseQuery("a:index"), "all"), true);
    assert.equal(matchesItem(item, parseQuery("u:index"), "all"), false);
    assert.equal(matchesItem(item, parseQuery("index"), "user"), false);
    assert.equal(matchesItem(item, parseQuery("index"), "assistant"), true);
    const shell = { kind: "shell" as const, text: "!ls" };
    assert.equal(matchesItem(shell, parseQuery("ls"), "user"), true);
  });

  it("filters by tool name", () => {
    const result = { kind: "toolResult" as const, toolName: "mcp__tools__bash", text: "done" };
    assert.equal(matchesItem(result, parseQuery("tr:bash done"), "all"), true);
    assert.equal(matchesItem(result, parseQuery("tc:bash done"), "all"), false);
    assert.equal(matchesItem(result, parseQuery("t:read"), "all"), false);
    assert.equal(toolNameMatches("Bash", "bash"), true);
    assert.equal(toolNameMatches("rebash", "bash"), false);
  });
});

describe("foldForIndex", () => {
  it("maps every member of a case-folding class to the same text", () => {
    assert.equal(foldForIndex("k"), foldForIndex("\u212a"), "Kelvin sign");
    assert.equal(foldForIndex("s"), foldForIndex("\u017f"), "long s");
    assert.equal(foldForIndex("σ"), foldForIndex("ς"), "final sigma");
    assert.equal(foldForIndex("ß"), foldForIndex("\u1e9e"), "capital sharp s");
    assert.equal(foldForIndex("é"), foldForIndex("É"));
  });

  it("keeps every case-insensitive match a substring of the folded text", () => {
    // Every character with a case mapping, and the characters those mappings produce.
    const cased = new Set<string>();
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        continue;
      }
      const character = String.fromCodePoint(codePoint);
      const lower = character.toLowerCase();
      const upper = character.toUpperCase();
      if (lower !== character || upper !== character) {
        cased.add(character);
        for (const produced of Array.from(lower + upper)) {
          cased.add(produced);
        }
      }
    }
    const characters = [...cased];
    const failures: string[] = [];
    for (const term of characters) {
      // The escaped term from termPatterns(), forced case-insensitive even for uppercase terms.
      const pattern = termPatterns(parseQuery(term))[0];
      const insensitive = new RegExp(pattern?.source ?? "", "iu");
      for (const text of characters) {
        if (insensitive.test(text) && !foldForIndex(text).includes(foldForIndex(term))) {
          failures.push(`${term} ~ ${text}`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });
});

describe("findTermRanges", () => {
  it("returns sorted, merged ranges for highlighting", () => {
    const patterns = termPatterns(parseQuery("ab bc"));
    assert.deepEqual(findTermRanges("xabcx ab", patterns), [
      { start: 1, end: 4 },
      { start: 6, end: 8 },
    ]);
  });
});
