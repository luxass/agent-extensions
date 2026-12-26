import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider, EditorComponent } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import inlineSkills, { EDITOR_CHANGED_WARNING } from "../src/inline-skills/index.ts";
import { createExtensionEvents } from "./fake-host.ts";

let skillsDir: string;
let github: SlashCommandInfo;
let commit: SlashCommandInfo;
let missing: SlashCommandInfo;

function skillCommand(name: string): SlashCommandInfo {
  const path = join(skillsDir, name, "SKILL.md");
  return {
    name: `skill:${name}`,
    description: `The ${name} skill.`,
    source: "skill",
    sourceInfo: { path, source: "local", scope: "user", origin: "top-level" },
  };
}

async function writeSkill(name: string, body: string) {
  const command = skillCommand(name);
  await mkdir(join(skillsDir, name));
  await writeFile(
    command.sourceInfo.path,
    `---\nname: ${name}\ndescription: ${command.description}\n---\n\n${body}\n`,
  );
  return command;
}

beforeAll(async () => {
  skillsDir = await mkdtemp(join(tmpdir(), "inline-skills-"));
  github = await writeSkill("github", "Use gh.");
  commit = await writeSkill("commit", "Write good commits.");
  missing = skillCommand("missing");
});

afterAll(async () => {
  await rm(skillsDir, { recursive: true, force: true });
});

function section(command: SlashCommandInfo, instructions: string): string {
  const name = command.name.slice("skill:".length);
  return [
    `# Skill: ${name}`,
    `Location: ${command.sourceInfo.path}`,
    `References are relative to ${join(skillsDir, name)}.`,
    "",
    instructions,
  ].join("\n");
}

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

function createHost(
  commands: SlashCommandInfo[],
  options: { mode?: ExtensionContext["mode"]; previousEditor?: EditorFactory } = {},
) {
  const { on, emit } = createExtensionEvents();
  const baseProvider = {
    triggerCharacters: ["@"],
    getSuggestions: vi.fn(async () => ({ prefix: "pi", items: [{ value: "pi", label: "pi" }] })),
    applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
  } satisfies AutocompleteProvider;
  const host = {
    baseProvider,
    notifications: [] as { message: string; type?: string }[],
    editorText: "",
    editorFactory: undefined as EditorFactory | undefined,
    autocomplete: undefined as AutocompleteProvider | undefined,
    startSession: () => emit({ type: "session_start", reason: "startup" }, ctx),
    submit: (text: string, source: InputEvent["source"] = "interactive") =>
      emit({ type: "input", text, source }, ctx),
  };
  const ctx = {
    mode: options.mode ?? "tui",
    hasUI: true,
    ui: {
      notify(message: string, type?: string) {
        host.notifications.push({ message, type });
      },
      getEditorText: () => host.editorText,
      setEditorText(text: string) {
        host.editorText = text;
      },
      addAutocompleteProvider(factory: (current: AutocompleteProvider) => AutocompleteProvider) {
        host.autocomplete = factory(baseProvider);
      },
      getEditorComponent: () => options.previousEditor,
      setEditorComponent(factory: EditorFactory | undefined) {
        host.editorFactory = factory;
      },
    },
  } as unknown as ExtensionContext;
  inlineSkills({ on, getCommands: () => commands } as unknown as ExtensionAPI);
  return host;
}

describe("input handler", () => {
  it("puts one block with the mentioned skills before the prompt", async () => {
    const host = createHost([github, commit]);
    const prompt = "Use /skill:commit, then /skill:github. Again /skill:commit and /skill:github.";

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

  it("prepends one block for a leading skill mention", async () => {
    const host = createHost([github]);
    const prompt = "/skill:github open a PR";
    const block = [
      `<skill name="github" location="${github.sourceInfo.path}">`,
      section(github, "Use gh."),
      "</skill>",
    ].join("\n");
    expect(await host.submit(prompt)).toStrictEqual({
      action: "transform",
      text: `${block}\n\n${prompt}`,
    });
  });

  it("leaves prompts without known mentions alone", async () => {
    const host = createHost([github]);
    for (const prompt of [
      "No mentions here.",
      "Unknown /skill:nope here.",
      "```\n/skill:github\n```",
    ]) {
      expect(await host.submit(prompt), prompt).toStrictEqual({ action: "continue" });
    }
  });

  it("leaves input from extensions alone", async () => {
    const host = createHost([github]);
    expect(await host.submit("Use /skill:github", "extension")).toStrictEqual({
      action: "continue",
    });
  });

  it("ignores commands that are not skills", async () => {
    const host = createHost([{ ...github, source: "prompt" }]);
    expect(await host.submit("Use /skill:github")).toStrictEqual({ action: "continue" });
  });

  it("blocks sending with an error when a skill cannot be read", async () => {
    const host = createHost([github, missing]);
    const prompt = "Use /skill:github and /skill:missing";

    const result = await host.submit(prompt);

    expect(result).toStrictEqual({ action: "handled" });
    expect(host.notifications).toHaveLength(1);
    expect(host.notifications[0]?.type).toBe("error");
    expect(host.notifications[0]?.message).toMatch(/^Inline skills: could not load a skill: /);
    expect(host.notifications[0]?.message).toMatch(/ENOENT/);
    expect(host.editorText, "the prompt goes back into the empty editor").toBe(prompt);
  });

  it("keeps text the user typed since submitting", async () => {
    const host = createHost([missing]);
    const submitted = host.submit("Use /skill:missing");
    host.editorText = "newer draft";

    expect(await submitted).toStrictEqual({ action: "handled" });
    expect(host.editorText).toBe("newer draft");
  });
});

describe("autocomplete provider", () => {
  const signal = new AbortController().signal;

  it("suggests matching skills after a mid-prompt slash", async () => {
    const host = createHost([github, commit]);
    await host.startSession();
    const line = "Open /skill:gi";
    const suggestions = await host.autocomplete?.getSuggestions([line], 0, line.length, { signal });

    expect(suggestions).toStrictEqual({
      prefix: "skill:gi",
      items: [{ value: "skill:github ", label: "/skill:github", description: "The github skill." }],
    });
    expect(host.autocomplete?.triggerCharacters).toStrictEqual(["@"]);
  });

  it("returns no suggestions when no skill matches", async () => {
    const host = createHost([github]);
    await host.startSession();
    const line = "Open /skill:zzz";
    expect(await host.autocomplete?.getSuggestions([line], 0, line.length, { signal })).toBeNull();
  });

  it("passes everything else to Pi's provider", async () => {
    const host = createHost([github]);
    await host.startSession();
    for (const line of ["/skill:gi", "look at @src/", "use /model"]) {
      const suggestions = await host.autocomplete?.getSuggestions([line], 0, line.length, {
        signal,
      });
      expect(host.baseProvider.getSuggestions, line).toHaveBeenLastCalledWith(
        [line],
        0,
        line.length,
        { signal },
      );
      expect(suggestions?.prefix, line).toBe("pi");
    }
    expect(host.baseProvider.getSuggestions).toHaveBeenCalledTimes(3);
  });

  it("does nothing outside the TUI", async () => {
    const host = createHost([github], { mode: "rpc" });
    await host.startSession();
    expect(host.autocomplete).toBeUndefined();
    expect(host.editorFactory).toBeUndefined();
  });
});

async function startWithEditor(missingMethod?: "requestAutocomplete" | "getCursor") {
  let text = "";
  const fake = {
    showingAutocomplete: false,
    render: () => [text],
    invalidate() {},
    getText: () => text,
    setText(value: string) {
      text = value;
    },
    handleInput(data: string) {
      if (!data.startsWith("\x1b")) text += data;
    },
    getLines: () => [text],
    getCursor: () => ({ line: 0, col: text.length }),
    isShowingAutocomplete: () => fake.showingAutocomplete,
    requestAutocomplete: vi.fn(),
  };
  if (missingMethod) Reflect.deleteProperty(fake, missingMethod);
  const host = createHost([github], { previousEditor: () => fake });
  await host.startSession();
  const factory = host.editorFactory;
  if (!factory) throw new Error("The extension did not set an editor component.");
  const editor = factory(undefined as never, undefined as never, undefined as never);
  return { host, fake, editor };
}

function typeText(editor: EditorComponent, text: string) {
  for (const character of text) editor.handleInput(character);
}

describe("editor wrapper", () => {
  it("requests autocomplete through the previous editor after a mid-prompt slash", async () => {
    const { editor, fake, host } = await startWithEditor();
    typeText(editor, "Please use ");
    expect(fake.requestAutocomplete).not.toHaveBeenCalled();

    typeText(editor, "/");
    expect(fake.requestAutocomplete).toHaveBeenCalledExactlyOnceWith({
      force: false,
      explicitTab: false,
    });

    typeText(editor, "sk");
    expect(fake.getText()).toBe("Please use /sk");
    expect(fake.requestAutocomplete).toHaveBeenCalledTimes(3);
    expect(host.notifications).toStrictEqual([]);
  });

  it("ignores a leading slash and slashes in paths or code", async () => {
    const { editor, fake } = await startWithEditor();
    for (const text of ["/sk", "path/to/", "run ` /sk"]) {
      editor.setText("");
      typeText(editor, text);
      expect(fake.requestAutocomplete, text).not.toHaveBeenCalled();
    }
  });

  it("does not request autocomplete again when Escape leaves the text unchanged", async () => {
    const { editor, fake } = await startWithEditor();
    typeText(editor, "use /skill:gi");
    expect(fake.requestAutocomplete).toHaveBeenCalled();
    fake.requestAutocomplete.mockClear();
    editor.handleInput("\x1b");
    expect(fake.requestAutocomplete).not.toHaveBeenCalled();
  });

  it("does not request autocomplete while the menu is showing", async () => {
    const { editor, fake } = await startWithEditor();
    editor.setText("use /skill:g");
    fake.showingAutocomplete = true;
    editor.handleInput("i");
    expect(editor.getText()).toBe("use /skill:gi");
    expect(fake.requestAutocomplete).not.toHaveBeenCalled();
  });

  it("suggests Tab and preserves typing when requestAutocomplete is missing", async () => {
    const { editor, host } = await startWithEditor("requestAutocomplete");
    typeText(editor, "use /skill:gi");
    expect(editor.getText()).toBe("use /skill:gi");
    expect(host.notifications).toMatchObject([{ type: "warning" }]);
    expect(host.notifications[0]?.message).toMatch(/\bTab\b/);
  });

  it("warns when another extension's editor lacks getCursor", async () => {
    const { host } = await startWithEditor("getCursor");
    expect(host.notifications).toStrictEqual([
      { message: EDITOR_CHANGED_WARNING, type: "warning" },
    ]);
  });
});
