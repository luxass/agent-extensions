import assert from "node:assert/strict";
import { describe, test } from "node:test";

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
  test("finds a mention at the start, in the middle, and at the end", () => {
    assert.deepEqual(mentionedNames("/skill:github open a PR"), ["skill:github"]);
    assert.deepEqual(mentionedNames("Open a PR with /skill:github and keep it short"), [
      "skill:github",
    ]);
    assert.deepEqual(mentionedNames("Open a PR with /skill:github"), ["skill:github"]);
  });

  test("finds mentions on later lines", () => {
    assert.deepEqual(mentionedNames("First line\n/skill:commit please"), ["skill:commit"]);
  });

  test("returns several skills once each, in order of first mention", () => {
    assert.deepEqual(
      mentionedNames(
        "Use /skill:commit, then /skill:github. Again /skill:commit and /skill:github",
      ),
      ["skill:commit", "skill:github"],
    );
  });

  test("ignores unknown skill names", () => {
    assert.deepEqual(mentionedNames("Use /skill:unknown and /skill:github"), ["skill:github"]);
    assert.deepEqual(mentionedNames("Use /skill:unknown"), []);
  });

  test("ignores mentions inside inline code", () => {
    assert.deepEqual(mentionedNames("Run `/skill:github` and /skill:commit"), ["skill:commit"]);
    assert.deepEqual(mentionedNames("Run ``x /skill:github y`` now"), []);
  });

  test("ignores mentions inside fenced code blocks", () => {
    const text = ["Before /skill:commit", "```", "/skill:github", "```", "After"].join("\n");
    assert.deepEqual(mentionedNames(text), ["skill:commit"]);
  });

  test("ignores mentions after an unclosed code span", () => {
    assert.deepEqual(mentionedNames("Run `/skill:github"), []);
  });

  test("ends a name at punctuation", () => {
    for (const punctuation of [",", ".", "!", "?", ";", ":", ")", "]", "}"]) {
      assert.deepEqual(
        mentionedNames(`Use /skill:github${punctuation} then stop`),
        ["skill:github"],
        `punctuation ${punctuation}`,
      );
    }
    assert.deepEqual(mentionedNames("(see /skill:gh-stack)"), ["skill:gh-stack"]);
  });

  test("does not match a longer or different name that starts with a known one", () => {
    assert.deepEqual(mentionedNames("Use /skill:github-extra"), []);
    assert.deepEqual(mentionedNames("Use /skill:github/path"), []);
    assert.deepEqual(mentionedNames("Use /skill:GitHub"), []);
  });

  test("needs whitespace or the start of the text before the slash", () => {
    assert.deepEqual(mentionedNames("https://x.dev/skill:github"), []);
    assert.deepEqual(mentionedNames("use(/skill:github)"), []);
  });

  test("returns nothing for prompts without mentions", () => {
    assert.deepEqual(mentionedNames("Just a normal prompt about skills."), []);
    assert.deepEqual(mentionedNames(""), []);
  });
});

describe("findPartialMention", () => {
  test("finds a partial mention after a mid-prompt slash", () => {
    assert.equal(findPartialMention(["use /"], 0, 5), "/");
    assert.equal(findPartialMention(["use /sk"], 0, 7), "/sk");
    assert.equal(findPartialMention(["use /skill:gi"], 0, 13), "/skill:gi");
  });

  test("uses only the text before the cursor", () => {
    assert.equal(findPartialMention(["use /skill:gi later"], 0, 13), "/skill:gi");
    assert.equal(findPartialMention(["use /skill:gi later"], 0, 19), undefined);
  });

  test("counts a mention at the start of a later line", () => {
    assert.equal(findPartialMention(["first", "/sk"], 1, 3), "/sk");
  });

  test("leaves a slash at the start of the message to Pi", () => {
    assert.equal(findPartialMention(["/skill:gi"], 0, 9), undefined);
    assert.equal(findPartialMention(["/"], 0, 1), undefined);
  });

  test("ignores slash commands that are not skills", () => {
    assert.equal(findPartialMention(["use /model"], 0, 10), undefined);
  });

  test("ignores a slash that does not follow whitespace", () => {
    assert.equal(findPartialMention(["path/to/"], 0, 8), undefined);
  });

  test("ignores mentions inside code", () => {
    assert.equal(findPartialMention(["run `/skill:gi"], 0, 14), undefined);
    assert.equal(findPartialMention(["```", "use /skill:gi"], 1, 13), undefined);
  });

  test("returns undefined for a cursor on a missing line", () => {
    assert.equal(findPartialMention(["use /sk"], 3, 0), undefined);
  });
});

describe("hideCode", () => {
  test("replaces code with spaces and keeps offsets and newlines", () => {
    assert.equal(hideCode("run `/skill:a` now"), "run            now");
    assert.equal(hideCode("run `/skill:a"), "run          ");
    assert.equal(hideCode("a\n```\nx\n```\nb"), "a\n   \n \n   \nb");
  });

  test("leaves text without code unchanged", () => {
    assert.equal(hideCode("plain /skill:a"), "plain /skill:a");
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

  test("formats one skill", async () => {
    assert.equal(
      await buildSkillBlock([github], readInstructions),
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

  test("combines several skills into one block with each name and location", async () => {
    assert.equal(
      await buildSkillBlock([commit, github], readInstructions),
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

  test("rejects when a skill cannot be read", async () => {
    await assert.rejects(buildSkillBlock([github, ghStack], readInstructions), /ENOENT/);
  });

  test("rejects without skills", async () => {
    await assert.rejects(buildSkillBlock([], readInstructions), /at least one skill/);
  });
});
