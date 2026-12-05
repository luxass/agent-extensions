/**
 * Host-independent parts of inline skills: finding `/skill:name` mentions, skipping code,
 * and building the combined `<skill>` block. `index.ts` connects them to Pi.
 */
import { dirname } from "node:path";

/** What a mention starts with in the prompt. */
export const SKILL_PREFIX = "/skill:";

/** What Pi's skill command names start with, such as `skill:github`. */
const SKILL_COMMAND_PREFIX = "skill:";

/** The parts of a Pi skill command (`SlashCommandInfo`) that inline skills use. */
export interface SkillCommand {
  /** The command name, such as `skill:github`. */
  name: string;
  sourceInfo: {
    /** The path of the skill's `SKILL.md`. */
    path: string;
  };
}

/** Reads a skill file and returns its instructions without frontmatter. */
export type ReadSkillInstructions = (path: string) => Promise<string>;

/**
 * A partial mention just before the cursor (`|` marks the cursor).
 *
 * @example
 * "use /|"          // matches "/"
 * "use /sk|"        // matches "/sk"
 * "use /skill:gi|"  // matches "/skill:gi"
 * "path/to/|"       // no match: the "/" is not after a space
 */
const PARTIAL_MENTION = /(?:^|[ \t])(\/[a-z0-9:-]*)$/;

/**
 * A complete mention, followed by whitespace, punctuation, or the end of the text.
 *
 * @example
 * "use /skill:github."        // matches "skill:github"
 * "(see /skill:gh-stack)"     // matches "skill:gh-stack"
 * "https://x.dev/skill:a"     // no match: the "/" is not after a space
 */
const MENTION = /(?:^|\s)\/(skill:[a-z0-9-]+)(?=$|[\s.,!?;:)\]}])/g;

/**
 * Return a skill command name without its `skill:` prefix.
 *
 * @example
 * skillName("skill:github")  // "github"
 */
export function skillName(commandName: string): string {
  return commandName.slice(SKILL_COMMAND_PREFIX.length);
}

/**
 * Return the partial skill mention before the cursor, or `undefined`.
 * A mention at the start of the message is left to Pi's own slash commands.
 *
 * @example
 * findPartialMention(["use /skill:gi"], 0, 13)   // "/skill:gi"
 * findPartialMention(["first", "/sk"], 1, 3)     // "/sk" (later lines count)
 * findPartialMention(["/skill:gi"], 0, 9)        // undefined: starts the message
 * findPartialMention(["use /model"], 0, 10)      // undefined: not a skill
 * findPartialMention(["run `/skill:gi"], 0, 14)  // undefined: inside code
 */
export function findPartialMention(
  lines: readonly string[],
  line: number,
  col: number,
): string | undefined {
  const textBeforeCursor = (lines[line] ?? "").slice(0, col);
  const mention = PARTIAL_MENTION.exec(textBeforeCursor)?.[1];
  if (!mention) return undefined;

  const couldBeSkill = SKILL_PREFIX.startsWith(mention) || mention.startsWith(SKILL_PREFIX);
  const startsMessage = line === 0 && textBeforeCursor === mention;
  if (!couldBeSkill || startsMessage) return undefined;

  const textUpToCursor = [...lines.slice(0, line), textBeforeCursor].join("\n");
  if (!hideCode(textUpToCursor).endsWith(mention)) return undefined;

  return mention;
}

/**
 * Return each known skill mentioned outside code, once, in order of first mention.
 * Mentions of unknown skills are ignored.
 *
 * @example
 * // skills: skill:github, skill:commit
 * findMentionedSkills("Use /skill:commit, /skill:github, /skill:commit, `/skill:x`", skills)
 * // [skill:commit, skill:github]
 */
export function findMentionedSkills<Skill extends { name: string }>(
  text: string,
  skills: readonly Skill[],
): Skill[] {
  const skillsByName = new Map(skills.map((skill) => [skill.name, skill]));
  const mentioned = new Set<Skill>();
  for (const [, name] of hideCode(text).matchAll(MENTION)) {
    const skill = name === undefined ? undefined : skillsByName.get(name);
    if (skill !== undefined) mentioned.add(skill);
  }
  return [...mentioned];
}

/**
 * Read every skill and combine them into one `<skill>` block.
 * All skills share one block: Pi's chat display folds only one leading block,
 * so it shows "[skill] github, commit" followed by the prompt.
 * Rejects if any skill cannot be read.
 *
 * @example
 * // The block for skill:github and skill:commit:
 * <skill name="github, commit" location="/Users/me/.agents/skills/github/SKILL.md">
 * # Skill: github
 * Location: /Users/me/.agents/skills/github/SKILL.md
 * References are relative to /Users/me/.agents/skills/github.
 *
 * …github instructions…
 *
 * ---
 *
 * # Skill: commit
 * …
 * </skill>
 */
export async function buildSkillBlock(
  skills: readonly SkillCommand[],
  readInstructions: ReadSkillInstructions,
): Promise<string> {
  const [firstSkill] = skills;
  if (firstSkill === undefined) throw new Error("buildSkillBlock needs at least one skill.");

  const names = skills.map((skill) => skillName(skill.name));

  // One section per skill, so the model still knows where each one came from.
  const sections = await Promise.all(
    skills.map(async (skill) => {
      const path = skill.sourceInfo.path;
      const instructions = (await readInstructions(path)).trim();
      return [
        `# Skill: ${skillName(skill.name)}`,
        `Location: ${path}`,
        `References are relative to ${dirname(path)}.`,
        "",
        instructions,
      ].join("\n");
    }),
  );

  return [
    `<skill name="${names.join(", ")}" location="${firstSkill.sourceInfo.path}">`,
    sections.join("\n\n---\n\n"),
    "</skill>",
  ].join("\n");
}

/**
 * Replace inline code and code fences with spaces, so mentions inside them are
 * ignored. Offsets stay the same. An unclosed code span runs to the end.
 *
 * @example
 * hideCode("run `/skill:a` now")  // "run            now"
 * hideCode("run `/skill:a")        // "run          "
 */
export function hideCode(text: string): string {
  return text.replace(/(`+)[\s\S]*?(?:\1|$)/g, (code) => code.replace(/[^\n]/g, " "));
}
