import { describe, expect, it } from "vitest";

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
    expect(query.terms).toStrictEqual(["index", "worker"]);
    expect(query.caseSensitive).toBe(false);
    expect(query.kinds).toBeUndefined();
  });

  it("keeps a quoted phrase as one literal term", () => {
    expect(parseQuery('"two words" three').terms).toStrictEqual(["two words", "three"]);
  });

  it("treats a quoted token with a colon as a literal, not a prefix", () => {
    const query = parseQuery('"a:b"');
    expect(query.terms).toStrictEqual(["a:b"]);
    expect(query.kinds).toBeUndefined();
  });

  it("turns on case sensitivity only when a term has an uppercase letter", () => {
    expect(parseQuery("readme").caseSensitive).toBe(false);
    expect(parseQuery("README").caseSensitive).toBe(true);
    expect(parseQuery("U:readme").caseSensitive).toBe(false);
    expect(parseQuery("t:Bash readme").caseSensitive).toBe(false);
  });

  it("reads role prefixes, with and without a value", () => {
    expect(parseQuery("u:").kinds).toStrictEqual(["user", "shell"]);
    const user = parseQuery("user:deploy now");
    expect(user.kinds).toStrictEqual(["user", "shell"]);
    expect(user.terms).toStrictEqual(["deploy", "now"]);
    expect(parseQuery("a:done").kinds).toStrictEqual(["assistant"]);
    expect(parseQuery('assistant:"all good"').terms).toStrictEqual(["all good"]);
  });

  it("reads tool prefixes and their optional tool name", () => {
    const anyTool = parseQuery("t: error");
    expect(anyTool.kinds).toStrictEqual(["toolCall", "toolResult"]);
    expect(anyTool.toolName).toBeUndefined();
    expect(anyTool.terms).toStrictEqual(["error"]);

    const bash = parseQuery("tool:bash rm");
    expect(bash.toolName).toBe("bash");
    expect(bash.terms).toStrictEqual(["rm"]);

    expect(parseQuery("tc:read").kinds).toStrictEqual(["toolCall"]);
    expect(parseQuery("call:").kinds).toStrictEqual(["toolCall"]);
    expect(parseQuery("tr:bash").kinds).toStrictEqual(["toolResult"]);
    expect(parseQuery("result:").kinds).toStrictEqual(["toolResult"]);
  });

  it("reads cwd: and leaves unknown prefixes as terms", () => {
    const query = parseQuery("cwd:dots http://example.com");
    expect(query.cwd).toBe("dots");
    expect(query.terms).toStrictEqual(["http://example.com"]);
  });

  it("recognizes standalone is:pinned only when enabled", () => {
    const literal = parseQuery("is:pinned");
    expect(literal.terms).toStrictEqual(["is:pinned"]);
    expect(literal.pinnedOnly).toBeUndefined();

    const pins = parseQuery("is:pinned", true);
    expect(pins.pinnedOnly).toBe(true);
    expect(pins.terms).toStrictEqual([]);
    expect(isEmptyQuery(pins)).toBe(false);

    const combined = parseQuery("u:deploy is:pinned failed", true);
    expect(combined.pinnedOnly).toBe(true);
    expect(combined.kinds).toStrictEqual(["user", "shell"]);
    expect(combined.terms).toStrictEqual(["deploy", "failed"]);
    expect(combined.fuzzyText).toBe("deploy failed");
  });

  it("keeps quoted and embedded is:pinned tokens literal", () => {
    const query = parseQuery('"is:pinned" is:"pinned" xis:pinned is:pinned!', true);
    expect(query.pinnedOnly).toBeUndefined();
    expect(query.terms).toStrictEqual(["is:pinned", "is:pinned", "xis:pinned", "is:pinned!"]);
  });

  it("knows when a query is empty", () => {
    expect(isEmptyQuery(parseQuery(""))).toBe(true);
    expect(isEmptyQuery(parseQuery("u:"))).toBe(false);
    expect(isEmptyQuery(parseQuery("name:auth"))).toBe(false);
    expect(isEmptyQuery(parseQuery("since:2d"))).toBe(false);
    expect(isEmptyQuery(parseQuery("until:2026-11-01"))).toBe(false);
    expect(isEmptyQuery(parseQuery("since:soon")), "an invalid filter is ignored").toBe(true);
  });
});

describe("parseQuery filters: name:, since:, until:", () => {
  const hour = 60 * 60 * 1000;

  it("reads durations in hours, days, and weeks", () => {
    expect(parseQuery("since:3h").since).toStrictEqual({ type: "ago", milliseconds: 3 * hour });
    expect(parseQuery("since:2d").since).toStrictEqual({ type: "ago", milliseconds: 48 * hour });
    expect(parseQuery("until:1w").until).toStrictEqual({ type: "ago", milliseconds: 168 * hour });
    expect(parseQuery("SINCE:2D").since).toStrictEqual({ type: "ago", milliseconds: 48 * hour });
  });

  it("reads a date as the start of that day in local time", () => {
    const startOfDay = new Date(2026, 10, 1).getTime();
    expect(parseQuery("since:2026-11-01").since).toStrictEqual({ type: "date", time: startOfDay });
    expect(parseQuery("until:2026-11-01").until).toStrictEqual({ type: "date", time: startOfDay });
  });

  it("keeps terms and other filters next to time filters", () => {
    const query = parseQuery("deploy since:2d u: until:3h failed");
    expect(query.terms).toStrictEqual(["deploy", "failed"]);
    expect(query.kinds).toStrictEqual(["user", "shell"]);
    expect(query.since?.type).toBe("ago");
    expect(query.until?.type).toBe("ago");
    expect(query.invalidFilterNotes).toBeUndefined();
  });

  it("ignores an invalid time value and explains what it needs", () => {
    for (const value of ["yesterday", "", "2", "2m", "-2d", "1.5d", "2026-02-30", "2026-1-1"]) {
      const query = parseQuery(`retry since:${value}`);
      expect(query.since, value).toBeUndefined();
      expect(query.terms, value).toStrictEqual(["retry"]);
      expect(query.invalidFilterNotes, value).toStrictEqual([
        "since: needs a duration like 2d or a date like 2026-11-01",
      ]);
    }
    expect(parseQuery("until:later since:nope").invalidFilterNotes).toStrictEqual([
      "until: needs a duration like 2d or a date like 2026-11-01",
      "since: needs a duration like 2d or a date like 2026-11-01",
    ]);
  });

  it("reads name: and its alias title:, with quoted values", () => {
    expect(parseQuery("name:auth retry").name).toBe("auth");
    expect(parseQuery("title:auth").name).toBe("auth");
    const quoted = parseQuery('name:"auth refactor" retry');
    expect(quoted.name).toBe("auth refactor");
    expect(quoted.terms).toStrictEqual(["retry"]);
    expect(parseQuery('title:"auth refactor"').name).toBe("auth refactor");
    expect(parseQuery("name:").name).toBeUndefined();
    expect(parseQuery("Name:Auth").caseSensitive, "the name does not set term case").toBe(false);
  });

  it("treats a quoted filter as a literal term", () => {
    const query = parseQuery('"since:2d" "name:auth"');
    expect(query.terms).toStrictEqual(["since:2d", "name:auth"]);
    expect(query.since).toBeUndefined();
    expect(query.name).toBeUndefined();
  });

  it("resolves relative bounds from the given time", () => {
    const now = Date.parse("2026-11-10T12:00:00.000Z");
    expect(resolveTimeRange(parseQuery("since:2d until:3h"), now)).toStrictEqual({
      since: now - 48 * hour,
      until: now - 3 * hour,
    });
    expect(resolveTimeRange(parseQuery("since:2026-11-01"), now)).toStrictEqual({
      since: new Date(2026, 10, 1).getTime(),
    });
    expect(resolveTimeRange(parseQuery("retry"), now)).toStrictEqual({});
  });

  it("keeps times from since up to, but not including, until", () => {
    const range = { since: 100, until: 200 };
    expect(inTimeRange(99, range)).toBe(false);
    expect(inTimeRange(100, range)).toBe(true);
    expect(inTimeRange(199, range)).toBe(true);
    expect(inTimeRange(200, range)).toBe(false);
    expect(inTimeRange(0, {})).toBe(true);
  });

  it("matches session names with smart case and never matches no name", () => {
    expect(sessionNameMatches("Auth refactor", "auth")).toBe(true);
    expect(sessionNameMatches("Auth refactor", "Auth")).toBe(true);
    expect(sessionNameMatches("auth refactor", "Auth")).toBe(false);
    expect(sessionNameMatches("auth refactor", "h re")).toBe(true);
    expect(sessionNameMatches("a.b", "a.b")).toBe(true);
    expect(sessionNameMatches("axb", "a.b")).toBe(false);
    expect(sessionNameMatches(undefined, "auth")).toBe(false);
  });
});

describe("matchesItem", () => {
  const item = { kind: "assistant" as const, text: "The Index Worker runs off the main thread." };

  it("requires every term (AND)", () => {
    expect(matchesItem(item, parseQuery("index thread"), "all")).toBe(true);
    expect(matchesItem(item, parseQuery("index missing"), "all")).toBe(false);
  });

  it("uses smart case", () => {
    expect(matchesItem(item, parseQuery("index worker"), "all")).toBe(true);
    expect(matchesItem(item, parseQuery("Index"), "all")).toBe(true);
    expect(matchesItem(item, parseQuery("INDEX"), "all")).toBe(false);
  });

  it("matches a quoted phrase literally", () => {
    expect(matchesItem(item, parseQuery('"main thread"'), "all")).toBe(true);
    expect(matchesItem(item, parseQuery('"thread main"'), "all")).toBe(false);
  });

  it("escapes regular-expression characters", () => {
    const code = { kind: "toolCall" as const, toolName: "bash", text: "bash grep -E 'a.*b' (x)" };
    expect(matchesItem(code, parseQuery("a.*b"), "all")).toBe(true);
    expect(matchesItem(code, parseQuery("(x)"), "all")).toBe(true);
    expect(matchesItem(code, parseQuery("a.b"), "all")).toBe(false);
  });

  it("combines role prefixes with the picker's role filter", () => {
    expect(matchesItem(item, parseQuery("a:index"), "all")).toBe(true);
    expect(matchesItem(item, parseQuery("u:index"), "all")).toBe(false);
    expect(matchesItem(item, parseQuery("index"), "user")).toBe(false);
    expect(matchesItem(item, parseQuery("index"), "assistant")).toBe(true);
    const shell = { kind: "shell" as const, text: "!ls" };
    expect(matchesItem(shell, parseQuery("ls"), "user")).toBe(true);
  });

  it("filters by tool name", () => {
    const result = { kind: "toolResult" as const, toolName: "mcp__tools__bash", text: "done" };
    expect(matchesItem(result, parseQuery("tr:bash done"), "all")).toBe(true);
    expect(matchesItem(result, parseQuery("tc:bash done"), "all")).toBe(false);
    expect(matchesItem(result, parseQuery("t:read"), "all")).toBe(false);
    expect(toolNameMatches("Bash", "bash")).toBe(true);
    expect(toolNameMatches("rebash", "bash")).toBe(false);
  });
});

describe("foldForIndex", () => {
  it("maps every member of a case-folding class to the same text", () => {
    expect(foldForIndex("k"), "Kelvin sign").toBe(foldForIndex("\u212a"));
    expect(foldForIndex("s"), "long s").toBe(foldForIndex("\u017f"));
    expect(foldForIndex("σ"), "final sigma").toBe(foldForIndex("ς"));
    expect(foldForIndex("ß"), "capital sharp s").toBe(foldForIndex("\u1e9e"));
    expect(foldForIndex("é")).toBe(foldForIndex("É"));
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
    expect(failures).toStrictEqual([]);
  });
});

describe("findTermRanges", () => {
  it("returns sorted, merged ranges for highlighting", () => {
    const patterns = termPatterns(parseQuery("ab bc"));
    expect(findTermRanges("xabcx ab", patterns)).toStrictEqual([
      { start: 1, end: 4 },
      { start: 6, end: 8 },
    ]);
  });
});
