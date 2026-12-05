import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";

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

before(async () => {
  skillsDir = await mkdtemp(join(tmpdir(), "inline-skills-"));
  github = await writeSkill("github", "Use gh.");
  commit = await writeSkill("commit", "Write good commits.");
  missing = skillCommand("missing", join(skillsDir, "missing", "SKILL.md"));
});

after(async () => {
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
  test("puts one block with the mentioned skills before the prompt", async () => {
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
    assert.deepEqual(result, { action: "transform", text: `${block}\n\n${prompt}` });
    assert.deepEqual(host.notifications, []);
  });

  test("loads a skill mentioned at the start once", async () => {
    const host = createFakeHost({ commands: [github] });

    const result = await host.submit("/skill:github open a PR, /skill:github.");

    assert.equal(result?.action, "transform");
    const text = result?.action === "transform" ? result.text : "";
    assert.equal(text.match(/<skill /g)?.length, 1);
    assert.equal(text.match(/# Skill: github/g)?.length, 1);
    assert.ok(text.endsWith("\n\n/skill:github open a PR, /skill:github."));
  });

  test("leaves prompts without known mentions alone", async () => {
    const host = createFakeHost({ commands: [github] });

    for (const prompt of [
      "No mentions here.",
      "Unknown /skill:nope here.",
      "Code `/skill:github` only.",
      "```\n/skill:github\n```",
    ]) {
      assert.deepEqual(await host.submit(prompt), { action: "continue" }, prompt);
    }
  });

  test("leaves input from extensions alone", async () => {
    const host = createFakeHost({ commands: [github] });

    assert.deepEqual(await host.submit("Use /skill:github", "extension"), { action: "continue" });
  });

  test("ignores commands that are not skills", async () => {
    const host = createFakeHost({
      commands: [{ ...github, source: "prompt" }],
    });

    assert.deepEqual(await host.submit("Use /skill:github"), { action: "continue" });
  });

  test("blocks sending with an error when a skill cannot be read", async () => {
    const host = createFakeHost({ commands: [github, missing] });
    const prompt = "Use /skill:github and /skill:missing";

    const result = await host.submit(prompt);

    assert.deepEqual(result, { action: "handled" });
    assert.equal(host.notifications.length, 1);
    assert.equal(host.notifications[0]?.type, "error");
    assert.match(host.notifications[0]?.message ?? "", /^Inline skills: could not load a skill: /);
    assert.match(host.notifications[0]?.message ?? "", /ENOENT/);
    assert.equal(host.editorText, prompt, "the prompt goes back into the empty editor");
  });

  test("keeps text the user typed since submitting", async () => {
    const host = createFakeHost({ commands: [missing] });
    host.editorText = "newer draft";

    await host.submit("Use /skill:missing");

    assert.equal(host.editorText, "newer draft");
  });
});

describe("autocomplete provider", () => {
  const signal = new AbortController().signal;

  test("suggests matching skills after a mid-prompt slash", async () => {
    const { provider } = recordingProvider();
    const host = createFakeHost({ commands: [github, commit], baseProvider: provider });
    await host.startSession();

    const suggestions = await host.autocomplete?.getSuggestions(["Open /skill:gi"], 0, 14, {
      signal,
    });

    assert.deepEqual(suggestions, {
      prefix: "skill:gi",
      items: [{ value: "skill:github ", label: "/skill:github", description: "The github skill." }],
    });
    assert.deepEqual(host.autocomplete?.triggerCharacters, ["@"]);
  });

  test("returns no suggestions when no skill matches", async () => {
    const host = createFakeHost({ commands: [github] });
    await host.startSession();

    assert.equal(
      await host.autocomplete?.getSuggestions(["Open /skill:zzz"], 0, 15, { signal }),
      null,
    );
  });

  test("passes everything else to Pi's provider", async () => {
    const { calls, provider } = recordingProvider();
    const host = createFakeHost({ commands: [github], baseProvider: provider });
    await host.startSession();

    for (const [line, col] of [
      ["/skill:gi", 9],
      ["look at @src/", 13],
      ["use /model", 10],
    ] as const) {
      const suggestions = await host.autocomplete?.getSuggestions([line], 0, col, { signal });
      assert.equal(suggestions?.prefix, "pi", line);
    }
    assert.equal(calls.length, 3);
  });

  test("does nothing outside the TUI", async () => {
    const host = createFakeHost({ commands: [github], mode: "rpc" });
    await host.startSession();

    assert.equal(host.autocomplete, undefined);
    assert.equal(host.editorFactory, undefined);
  });
});

describe("editor wrapper", () => {
  test("wraps the previous editor", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);

    assert.equal(editor, fake);
  });

  test("opens autocomplete after a mid-prompt slash", async () => {
    const fake = createFakeEditor();
    const { editor, host } = await startWithEditor(fake);

    typeText(editor, "Please use ");
    assert.deepEqual(fake.autocompleteRequests, []);

    typeText(editor, "/");
    assert.deepEqual(fake.autocompleteRequests, [{ force: false, explicitTab: false }]);

    typeText(editor, "sk");
    assert.equal(fake.autocompleteRequests.length, 3);
    assert.deepEqual(host.notifications, []);
  });

  test("does not open autocomplete for a slash at the start or inside a word", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);

    typeText(editor, "/sk");
    editor.setText("");
    typeText(editor, "path/to/");
    editor.setText("");
    typeText(editor, "run ` /sk");

    assert.deepEqual(fake.autocompleteRequests, []);
  });

  test("does not reopen the menu for keys that leave the text unchanged", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);
    typeText(editor, "use /skill:gi");
    const requests = fake.autocompleteRequests.length;

    editor.handleInput("\x1b");

    assert.equal(fake.autocompleteRequests.length, requests);
  });

  test("does not request autocomplete while the menu is showing", async () => {
    const fake = createFakeEditor();
    const { editor } = await startWithEditor(fake);
    fake.showingAutocomplete = true;

    typeText(editor, "use /skill:gi");

    assert.deepEqual(fake.autocompleteRequests, []);
  });

  test("warns and falls back to Tab when requestAutocomplete is missing", async () => {
    const fake = createFakeEditor({ withoutRequestAutocomplete: true });
    const { editor, host } = await startWithEditor(fake);

    typeText(editor, "use /skill:gi");

    assert.equal(editor, fake);
    assert.equal(editor.getText(), "use /skill:gi", "typing still works");
    assert.deepEqual(host.notifications, [{ message: EDITOR_CHANGED_WARNING, type: "warning" }]);
  });

  test("warns when another extension's editor lacks the cursor methods", async () => {
    const fake = createFakeEditor();
    Reflect.deleteProperty(fake, "getCursor");
    const { host } = await startWithEditor(fake);

    assert.deepEqual(host.notifications, [{ message: EDITOR_CHANGED_WARNING, type: "warning" }]);
  });
});
