import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  findTermRanges,
  foldForIndex,
  isEmptyQuery,
  matchesItem,
  parseQuery,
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

  it("knows when a query is empty", () => {
    assert.equal(isEmptyQuery(parseQuery("")), true);
    assert.equal(isEmptyQuery(parseQuery("u:")), false);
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
