import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EDITOR_CHANGED_WARNING } from "../src/inline-skills/index.ts";
import {
  createEditor,
  createFakeEditor,
  createFakeHost,
  skillCommand,
  typeText,
  type FakeEditor,
} from "./fake-host.ts";

let skillsDir: string;
let github: SlashCommandInfo;
let commit: SlashCommandInfo;
let missing: SlashCommandInfo;

/** Write `<skillsDir>/<name>/SKILL.md` with frontmatter and return its command. */
async function writeSkill(name: string, body: string): Promise<SlashCommandInfo> {
  const dir = join(skillsDir, name);
  await mkdir(dir);
  const path = join(dir, "SKILL.md");
  await writeFile(path, `---\nname: ${name}\ndescription: The ${name} skill.\n---\n\n${body}\n`);
  return skillCommand(name, path, `The ${name} skill.`);
}

beforeAll(async () => {
  skillsDir = await mkdtemp(join(tmpdir(), "inline-skills-"));
  github = await writeSkill("github", "Use gh.");
  commit = await writeSkill("commit", "Write good commits.");
  missing = skillCommand("missing", join(skillsDir, "missing", "SKILL.md"));
});

afterAll(async () => {
  await rm(skillsDir, { recursive: true, force: true });
});

function section(command: SlashCommandInfo, instructions: string): string {
  const name = command.name.slice("skill:".length);
  const path = command.sourceInfo.path;
  return [
    `# Skill: ${name}`,
    `Location: ${path}`,
    `References are relative to ${join(skillsDir, name)}.`,
    "",
    instructions,
  ].join("\n");
}

/** Pi's provider: records calls and returns a marker suggestion. */
function recordingProvider() {
  const calls: unknown[][] = [];
  const provider: AutocompleteProvider = {
    triggerCharacters: ["@"],
    async getSuggestions(...args) {
      calls.push(args);
      return { prefix: "pi", items: [{ value: "pi", label: "pi" }] };
    },
    applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
  };
  return { calls, provider };
}

/** Start a session whose previous editor is `editor`, then build the wrapped editor. */
async function startWithEditor(editor: FakeEditor) {
  const host = createFakeHost({ commands: [github], previousEditor: () => editor });
  await host.startSession();
  return { host, editor: createEditor(host) };
}

describe("input handler", () => {
  it("puts one block with the mentioned skills before the prompt", async () => {
    const host = createFakeHost({ commands: [github, commit] });
    const prompt = "Use /skill:commit, then /skill:github. Again /skill:commit.";

    const result = await host.submit(prompt);

    const block = [
      `<skill name="commit, github" location="${commit.sourceInfo.path}">`,
      section(commit, "Write good commits."),
      "",
      "---",
      "",
      section(github, "Use gh."),
      "</skill>",
    ].join("\n");
    expect(result).toStrictEqual({ action: "transform", text: `${block}\n\n${prompt}` });
    expect(host.notifications).toStrictEqual([]);
  });

  it("loads a skill mentioned at the start once", async () => {
    const host = createFakeHost({ commands: [github] });

    const result = await host.submit("/skill:github open a PR, /skill:github.");

    expect(result?.action).toBe("transform");
    const text = result?.action === "transform" ? result.text : "";
    expect(text.match(/<skill /g)?.length).toBe(1);
    expect(text.match(/# Skill: github/g)?.length).toBe(1);
    expect(text.endsWith("\n\n/skill:github open a PR, /skill:github.")).toBeTruthy();
  });

  it("leaves prompts without known mentions alone", async () => {
    const host = createFakeHost({ commands: [github] });

    for (const prompt of [
      "No mentions here.",
      "Unknown /skill:nope here.",
      "Code `/skill:github` only.",
      "```\n/skill:github\n```",
    ]) {
      expect(await host.submit(prompt), prompt).toStrictEqual({ action: "continue" });
    }
  });

  it("leaves input from extensions alone", async () => {
    const host = createFakeHost({ commands: [github] });

    expect(await host.submit("Use /skill:github", "extension")).toStrictEqual({
      action: "continue",
    });
  });

  it("ignores commands that are not skills", async () => {
    const host = createFakeHost({
      commands: [{ ...github, source: "prompt" }],
    });

    expect(await host.submit("Use /skill:github")).toStrictEqual({ action: "continue" });
  });

  it("blocks sending with an error when a skill cannot be read", async () => {
    const host = createFakeHost({ commands: [github, missing] });
    const prompt = "Use /skill:github and /skill:missing";

    const result = await host.submit(prompt);

    expect(result).toStrictEqual({ action: "handled" });
    expect(host.notifications).toHaveLength(1);
    expect(host.notifications[0]?.type).toBe("error");
    expect(host.notifications[0]?.message ?? "").toMatch(
      /^Inline skills: could not load a skill: /,
    );
    expect(host.notifications[0]?.message ?? "").toMatch(/ENOENT/);
    expect(host.editorText, "the prompt goes back into the empty editor").toBe(prompt);
  });

  it("keeps text the user typed since submitting", async () => {
    const host = createFakeHost({ commands: [missing] });
    host.editorText = "newer draft";

    await host.submit("Use /skill:missing");

    expect(host.editorText).toBe("newer draft");
  });
});

describe("autocomplete provider", () => {
  const signal = new AbortController().signal;

  it("suggests matching skills after a mid-prompt slash", async () => {
    const { provider } = recordingProvider();
    const host = createFakeHost({ commands: [github, commit], baseProvider: provider });
    await host.startSession();

    const suggestions = await host.autocomplete?.getSuggestions(["Open /skill:gi"], 0, 14, {
      signal,
    });

    expect(suggestions).toStrictEqual({
      prefix: "skill:gi",
      items: [{ value: "skill:github ", label: "/skill:github", description: "The github skill." }],
    });
    expect(host.autocomplete?.triggerCharacters).toStrictEqual(["@"]);
  });

  it("returns no suggestions when no skill matches", async () => {
    const host = createFakeHost({ commands: [github] });
    await host.startSession();

    expect(
      await host.autocomplete?.getSuggestions(["Open /skill:zzz"], 0, 15, { signal }),
    ).toBeNull();
  });

  it("passes everything else to Pi's provider", async () => {
    const { calls, provider } = recordingProvider();
    const host = createFakeHost({ commands: [github], baseProvider: provider });
    await host.startSession();

    for (const [line, col] of [
      ["/skill:gi", 9],
      ["look at @src/", 13],
      ["use /model", 10],
    ] as const) {
      const suggestions = await host.autocomplete?.getSuggestions([line], 0, col, { signal });
      expect(suggestions?.prefix, line).toBe("pi");
    }
    expect(calls).toHaveLength(3);
  });

  it("does nothing outside the TUI", async () => {
    const host = createFakeHost({ commands: [github], mode: "rpc" });
    await host.startSession();

    expect(host.autocomplete).toBeUndefined();
    expect(host.editorFactory).toBeUndefined();
  });
});

describe("editor wrapper", () => {
  it("wraps the previous editor", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);

    expect(editor).toBe(fake);
  });

  it("opens autocomplete after a mid-prompt slash", async () => {
    const fake = createFakeEditor();
    const { editor, host } = await startWithEditor(fake);

    typeText(editor, "Please use ");
    expect(fake.autocompleteRequests).toStrictEqual([]);

    typeText(editor, "/");
    expect(fake.autocompleteRequests).toStrictEqual([{ force: false, explicitTab: false }]);

    typeText(editor, "sk");
    expect(fake.autocompleteRequests).toHaveLength(3);
    expect(host.notifications).toStrictEqual([]);
  });

  it("does not open autocomplete for a slash at the start or inside a word", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);

    typeText(editor, "/sk");
    editor.setText("");
    typeText(editor, "path/to/");
    editor.setText("");
    typeText(editor, "run ` /sk");

    expect(fake.autocompleteRequests).toStrictEqual([]);
  });

  it("does not reopen the menu for keys that leave the text unchanged", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);
    typeText(editor, "use /skill:gi");
    const requests = fake.autocompleteRequests.length;

    editor.handleInput("\x1b");

    expect(fake.autocompleteRequests.length).toBe(requests);
  });

  it("does not request autocomplete while the menu is showing", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);
    fake.showingAutocomplete = true;

    typeText(editor, "use /skill:gi");

    expect(fake.autocompleteRequests).toStrictEqual([]);
  });

  it("warns and falls back to Tab when requestAutocomplete is missing", async () => {
    const fake = createFakeEditor({ withoutRequestAutocomplete: true });
    const { editor, host } = await startWithEditor(fake);

    typeText(editor, "use /skill:gi");

    expect(editor).toBe(fake);
    expect(editor.getText(), "typing still works").toBe("use /skill:gi");
    expect(host.notifications).toStrictEqual([
      { message: EDITOR_CHANGED_WARNING, type: "warning" },
    ]);
  });

  it("warns when another extension's editor lacks the cursor methods", async () => {
    const fake = createFakeEditor();
    Reflect.deleteProperty(fake, "getCursor");
    const { host } = await startWithEditor(fake);

    expect(host.notifications).toStrictEqual([
      { message: EDITOR_CHANGED_WARNING, type: "warning" },
    ]);
  });
});
