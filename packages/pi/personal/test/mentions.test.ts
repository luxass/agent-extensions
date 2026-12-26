import { describe, expect, it, vi } from "vitest";

import {
  buildSkillBlock,
  findMentionedSkills,
  findPartialMention,
  hideCode,
  type SkillCommand,
} from "../src/inline-skills/mentions.ts";

function skill(name: string): SkillCommand {
  return { name: `skill:${name}`, sourceInfo: { path: `/skills/${name}/SKILL.md` } };
}

const github = skill("github");
const commit = skill("commit");
const ghStack = skill("gh-stack");
const knownSkills = [github, commit, ghStack];

describe("findMentionedSkills", () => {
  it("finds known mentions at word boundaries outside code", () => {
    for (const [text, expected] of [
      ["/skill:github open a PR", github],
      ["Open a PR with /skill:github and keep it short", github],
      ["Open a PR with /skill:github", github],
      ["First line\n/skill:commit please", commit],
      ["Use /skill:unknown and /skill:github", github],
      ["Run `/skill:github` and /skill:commit", commit],
      ["Before /skill:commit\n```\n/skill:github\n```\nAfter", commit],
      ["(see /skill:gh-stack)", ghStack],
    ] as const) {
      expect(findMentionedSkills(text, knownSkills), text).toStrictEqual([expected]);
    }
  });

  it("returns several skills once each, in order of first mention", () => {
    const text = "Use /skill:commit, then /skill:github. Again /skill:commit and /skill:github";
    expect(findMentionedSkills(text, knownSkills)).toStrictEqual([commit, github]);
  });

  it("ends a name at punctuation", () => {
    for (const punctuation of [",", ".", "!", "?", ";", ":", ")", "]", "}"]) {
      const text = `Use /skill:github${punctuation} then stop`;
      expect(findMentionedSkills(text, knownSkills), text).toStrictEqual([github]);
    }
  });

  it("ignores unknown names, code, paths and prompts without mentions", () => {
    for (const text of [
      "Use /skill:unknown",
      "Run ``x /skill:github y`` now",
      "Use /skill:github-extra",
      "Use /skill:github/path",
      "Use /skill:GitHub",
      "https://x.dev/skill:github",
      "use(/skill:github)",
      "Just a normal prompt about skills.",
      "",
    ]) {
      expect(findMentionedSkills(text, knownSkills), JSON.stringify(text)).toStrictEqual([]);
    }
  });
});

describe("findPartialMention", () => {
  it("finds partial mentions after a mid-prompt slash", () => {
    for (const mention of ["/", "/sk", "/skill:gi"]) {
      const text = `use ${mention}`;
      expect(findPartialMention([text], 0, text.length), text).toBe(mention);
    }
  });

  it("uses only the text before the cursor", () => {
    expect(findPartialMention(["use /skill:gi later"], 0, 13)).toBe("/skill:gi");
    expect(findPartialMention(["use /skill:gi later"], 0, 19)).toBeUndefined();
  });

  it("counts a mention at the start of a later line", () => {
    expect(findPartialMention(["first", "/sk"], 1, 3)).toBe("/sk");
  });

  it("leaves leading slashes, other commands and paths to Pi", () => {
    for (const text of ["/skill:gi", "/", "use /model", "path/to/"]) {
      expect(findPartialMention([text], 0, text.length), text).toBeUndefined();
    }
  });

  it("ignores mentions inside code", () => {
    expect(findPartialMention(["```", "use /skill:gi"], 1, 13)).toBeUndefined();
  });

  it("returns undefined for a cursor on a missing line", () => {
    expect(findPartialMention(["use /sk"], 3, 0)).toBeUndefined();
  });
});

it("hideCode replaces code with spaces and preserves offsets and newlines", () => {
  expect(hideCode("run `/skill:a` now")).toBe("run            now");
  expect(hideCode("run `/skill:a")).toBe("run          ");
  expect(hideCode("a\n```\nx\n```\nb")).toBe("a\n   \n \n   \nb");
  expect(hideCode("plain /skill:a")).toBe("plain /skill:a");
});

describe("buildSkillBlock", () => {
  it("formats one skill", async () => {
    const readInstructions = vi.fn(async () => "\nGitHub instructions.\n");
    const block = await buildSkillBlock([github], readInstructions);
    expect(readInstructions).toHaveBeenCalledExactlyOnceWith(github.sourceInfo.path);
    expect(block).toBe(
      [
        '<skill name="github" location="/skills/github/SKILL.md">',
        "# Skill: github",
        "Location: /skills/github/SKILL.md",
        "References are relative to /skills/github.",
        "",
        "GitHub instructions.",
        "</skill>",
      ].join("\n"),
    );
  });

  it("rejects without skills", async () => {
    await expect(buildSkillBlock([], async () => "")).rejects.toThrow(/at least one skill/);
  });
});
