/**
 * Inline skills: use `/skill:name` anywhere in a prompt, not only at the start.
 *
 * - Autocomplete suggests skills after a mid-prompt `/`.
 * - On submit, each mentioned skill is loaded once and placed before the prompt.
 *
 * @example
 * // You type:
 * Open a PR with /skill:github and keep it short.
 *
 * // The model receives:
 * <skill name="github" location="…/github/SKILL.md">
 * …instructions…
 * </skill>
 *
 * Open a PR with /skill:github and keep it short.
 */
import { readFile } from "node:fs/promises";

import {
  CustomEditor,
  stripFrontmatter,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, type EditorComponent } from "@earendil-works/pi-tui";

import {
  buildSkillBlock,
  findMentionedSkills,
  findPartialMention,
  SKILL_PREFIX,
  skillName,
} from "./mentions.ts";

/** Shown when the editor lacks the methods that open autocomplete after a mid-prompt `/`. */
export const EDITOR_CHANGED_WARNING =
  "Inline skills: Pi's editor changed. Use Tab to complete skills.";

/** Read a skill file and drop its frontmatter. */
async function readSkillInstructions(path: string): Promise<string> {
  return stripFrontmatter(await readFile(path, "utf8"));
}

export default function inlineSkills(pi: ExtensionAPI) {
  const getSkills = () => pi.getCommands().filter((command) => command.source === "skill");

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    /**
     * Wrap Pi's autocomplete provider (`current`). Mid-prompt skill mentions get
     * skill suggestions; everything else goes to `current` unchanged.
     *
     * @example
     * "Open a PR with /skill:gi|"
     * // Menu shows: /skill:github, /skill:gh-stack
     * // Enter or Tab gives: "Open a PR with /skill:github |"
     *
     * "/mod|"  or  "look at @src/|"
     * // Not a mid-prompt skill mention: Pi's own suggestions.
     */
    ctx.ui.addAutocompleteProvider((current) => ({
      triggerCharacters: current.triggerCharacters,

      async getSuggestions(lines, line, col, options) {
        const mention = findPartialMention(lines, line, col);
        if (!mention) return current.getSuggestions(lines, line, col, options);

        const query = mention.slice(SKILL_PREFIX.length);
        const matches = fuzzyFilter(getSkills(), query, (skill) => skillName(skill.name));
        if (matches.length === 0) return null;

        return {
          // Without the leading "/", Pi treats this as a text completion: Enter
          // inserts the skill instead of submitting the prompt.
          prefix: mention.slice(1),
          items: matches.map((skill) => ({
            value: `${skill.name} `,
            label: `/${skill.name}`,
            description: skill.description,
          })),
        };
      },

      applyCompletion: (...args) => current.applyCompletion(...args),
      shouldTriggerFileCompletion: (...args) =>
        current.shouldTriggerFileCompletion?.(...args) ?? true,
    }));

    openAutocompleteOnSlash(ctx);
  });

  /**
   * Prepend each known skill mentioned outside code, once, in order of first mention.
   * See `buildSkillBlock` for the block format.
   *
   * @example
   * // You type:
   * Use /skill:github, then /skill:commit. Again /skill:github, but not `/skill:commit`.
   *
   * // The model receives one <skill name="github, commit" …> block, a blank line,
   * // and the prompt unchanged.
   */
  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return { action: "continue" };

    const skills = findMentionedSkills(event.text, getSkills());
    if (skills.length === 0) return { action: "continue" };

    try {
      const block = await buildSkillBlock(skills, readSkillInstructions);

      // Pi only expands a skill at the very start of the prompt. Our block comes
      // first, so a leading mention is not expanded a second time.
      return { action: "transform", text: `${block}\n\n${event.text}` };
    } catch (error) {
      // Do not send the prompt without a skill the user asked for.
      ctx.ui.notify(`Inline skills: could not load a skill: ${String(error)}`, "error");
      if (!ctx.ui.getEditorText()) ctx.ui.setEditorText(event.text);
      return { action: "handled" };
    }
  });
}

/** The editor methods that opening autocomplete after a mid-prompt `/` needs. */
interface AutocompleteEditor extends EditorComponent {
  getLines(): string[];
  getCursor(): { line: number; col: number };
  isShowingAutocomplete(): boolean;
  /** Private in Pi's `Editor`. It may disappear in a later Pi release. */
  requestAutocomplete(options: { force: boolean; explicitTab: boolean }): void;
}

/** Whether the editor has every method `AutocompleteEditor` lists. */
function isAutocompleteEditor(editor: EditorComponent): editor is AutocompleteEditor {
  const candidate = editor as Partial<AutocompleteEditor>;
  return (
    typeof candidate.getLines === "function" &&
    typeof candidate.getCursor === "function" &&
    typeof candidate.isShowingAutocomplete === "function" &&
    typeof candidate.requestAutocomplete === "function"
  );
}

/**
 * Pi does not accept "/" as an autocomplete trigger in the middle of a prompt.
 * Wrap the editor and open its autocomplete after each edit that leaves the
 * cursor on a skill mention.
 *
 * This uses the editor's private `requestAutocomplete()` method. Without it,
 * or with an editor from another extension that lacks the cursor methods,
 * the editor is left alone and a warning suggests Tab instead.
 *
 * @example
 * // Typing "/" in "Please use |"   -> menu opens
 * // Typing "g" in "use /skill:|"   -> menu opens or updates
 * // Escape in "use /skill:gi|"     -> menu closes and stays closed
 */
function openAutocompleteOnSlash(ctx: ExtensionContext) {
  const createPreviousEditor = ctx.ui.getEditorComponent();

  ctx.ui.setEditorComponent((tui, theme, keybindings) => {
    const editor =
      createPreviousEditor?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings);

    if (!isAutocompleteEditor(editor)) {
      ctx.ui.notify(EDITOR_CHANGED_WARNING, "warning");
      return editor;
    }

    const handleInput = editor.handleInput.bind(editor);
    editor.handleInput = (data) => {
      const textBefore = editor.getText();
      handleInput(data);

      // Keys that do not change the text, such as Escape, keep the menu closed.
      const textChanged = editor.getText() !== textBefore;
      if (!textChanged || editor.isShowingAutocomplete()) return;

      const { line, col } = editor.getCursor();
      if (findPartialMention(editor.getLines(), line, col)) {
        editor.requestAutocomplete({ force: false, explicitTab: false });
      }
    };

    return editor;
  });
}
