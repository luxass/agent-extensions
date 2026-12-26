import { describe, expect, it } from "vitest";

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

function mentionedNames(text: string): string[] {
  return findMentionedSkills(text, knownSkills).map((found) => found.name);
}

describe("findMentionedSkills", () => {
  it("finds a mention at the start, in the middle, and at the end", () => {
    expect(mentionedNames("/skill:github open a PR")).toStrictEqual(["skill:github"]);
    expect(mentionedNames("Open a PR with /skill:github and keep it short")).toStrictEqual([
      "skill:github",
    ]);
    expect(mentionedNames("Open a PR with /skill:github")).toStrictEqual(["skill:github"]);
  });

  it("finds mentions on later lines", () => {
    expect(mentionedNames("First line\n/skill:commit please")).toStrictEqual(["skill:commit"]);
  });

  it("returns several skills once each, in order of first mention", () => {
    expect(
      mentionedNames(
        "Use /skill:commit, then /skill:github. Again /skill:commit and /skill:github",
      ),
    ).toStrictEqual(["skill:commit", "skill:github"]);
  });

  it("ignores unknown skill names", () => {
    expect(mentionedNames("Use /skill:unknown and /skill:github")).toStrictEqual(["skill:github"]);
    expect(mentionedNames("Use /skill:unknown")).toStrictEqual([]);
  });

  it("ignores mentions inside inline code", () => {
    expect(mentionedNames("Run `/skill:github` and /skill:commit")).toStrictEqual(["skill:commit"]);
    expect(mentionedNames("Run ``x /skill:github y`` now")).toStrictEqual([]);
  });

  it("ignores mentions inside fenced code blocks", () => {
    const text = ["Before /skill:commit", "```", "/skill:github", "```", "After"].join("\n");
    expect(mentionedNames(text)).toStrictEqual(["skill:commit"]);
  });

  it("ignores mentions after an unclosed code span", () => {
    expect(mentionedNames("Run `/skill:github")).toStrictEqual([]);
  });

  it("ends a name at punctuation", () => {
    for (const punctuation of [",", ".", "!", "?", ";", ":", ")", "]", "}"]) {
      expect(
        mentionedNames(`Use /skill:github${punctuation} then stop`),
        `punctuation ${punctuation}`,
      ).toStrictEqual(["skill:github"]);
    }
    expect(mentionedNames("(see /skill:gh-stack)")).toStrictEqual(["skill:gh-stack"]);
  });

  it("does not match a longer or different name that starts with a known one", () => {
    expect(mentionedNames("Use /skill:github-extra")).toStrictEqual([]);
    expect(mentionedNames("Use /skill:github/path")).toStrictEqual([]);
    expect(mentionedNames("Use /skill:GitHub")).toStrictEqual([]);
  });

  it("needs whitespace or the start of the text before the slash", () => {
    expect(mentionedNames("https://x.dev/skill:github")).toStrictEqual([]);
    expect(mentionedNames("use(/skill:github)")).toStrictEqual([]);
  });

  it("returns nothing for prompts without mentions", () => {
    expect(mentionedNames("Just a normal prompt about skills.")).toStrictEqual([]);
    expect(mentionedNames("")).toStrictEqual([]);
  });
});

describe("findPartialMention", () => {
  it("finds a partial mention after a mid-prompt slash", () => {
    expect(findPartialMention(["use /"], 0, 5)).toBe("/");
    expect(findPartialMention(["use /sk"], 0, 7)).toBe("/sk");
    expect(findPartialMention(["use /skill:gi"], 0, 13)).toBe("/skill:gi");
  });

  it("uses only the text before the cursor", () => {
    expect(findPartialMention(["use /skill:gi later"], 0, 13)).toBe("/skill:gi");
    expect(findPartialMention(["use /skill:gi later"], 0, 19)).toBeUndefined();
  });

  it("counts a mention at the start of a later line", () => {
    expect(findPartialMention(["first", "/sk"], 1, 3)).toBe("/sk");
  });

  it("leaves a slash at the start of the message to Pi", () => {
    expect(findPartialMention(["/skill:gi"], 0, 9)).toBeUndefined();
    expect(findPartialMention(["/"], 0, 1)).toBeUndefined();
  });

  it("ignores slash commands that are not skills", () => {
    expect(findPartialMention(["use /model"], 0, 10)).toBeUndefined();
  });

  it("ignores a slash that does not follow whitespace", () => {
    expect(findPartialMention(["path/to/"], 0, 8)).toBeUndefined();
  });

  it("ignores mentions inside code", () => {
    expect(findPartialMention(["run `/skill:gi"], 0, 14)).toBeUndefined();
    expect(findPartialMention(["```", "use /skill:gi"], 1, 13)).toBeUndefined();
  });

  it("returns undefined for a cursor on a missing line", () => {
    expect(findPartialMention(["use /sk"], 3, 0)).toBeUndefined();
  });
});

describe("hideCode", () => {
  it("replaces code with spaces and keeps offsets and newlines", () => {
    expect(hideCode("run `/skill:a` now")).toBe("run            now");
    expect(hideCode("run `/skill:a")).toBe("run          ");
    expect(hideCode("a\n```\nx\n```\nb")).toBe("a\n   \n \n   \nb");
  });

  it("leaves text without code unchanged", () => {
    expect(hideCode("plain /skill:a")).toBe("plain /skill:a");
  });
});

describe("buildSkillBlock", () => {
  const instructionsByPath = new Map([
    [github.sourceInfo.path, "\nGitHub instructions.\n"],
    [commit.sourceInfo.path, "Commit instructions."],
  ]);

  async function readInstructions(path: string): Promise<string> {
    const instructions = instructionsByPath.get(path);
    if (instructions === undefined) throw new Error(`ENOENT: ${path}`);
    return instructions;
  }

  it("formats one skill", async () => {
    expect(await buildSkillBlock([github], readInstructions)).toBe(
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

  it("combines several skills into one block with each name and location", async () => {
    expect(await buildSkillBlock([commit, github], readInstructions)).toBe(
      [
        '<skill name="commit, github" location="/skills/commit/SKILL.md">',
        "# Skill: commit",
        "Location: /skills/commit/SKILL.md",
        "References are relative to /skills/commit.",
        "",
        "Commit instructions.",
        "",
        "---",
        "",
        "# Skill: github",
        "Location: /skills/github/SKILL.md",
        "References are relative to /skills/github.",
        "",
        "GitHub instructions.",
        "</skill>",
      ].join("\n"),
    );
  });

  it("rejects when a skill cannot be read", async () => {
    await expect(buildSkillBlock([github, ghStack], readInstructions)).rejects.toThrow(/ENOENT/);
  });

  it("rejects without skills", async () => {
    await expect(buildSkillBlock([], readInstructions)).rejects.toThrow(/at least one skill/);
  });
});
