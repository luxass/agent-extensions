import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  InputEventResult,
  SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider, EditorComponent } from "@earendil-works/pi-tui";

import inlineSkills from "../src/inline-skills/index.ts";

/** Builds the prompt editor, as passed to `ctx.ui.setEditorComponent()`. */
type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

/** A notification shown with `ctx.ui.notify`. */
export interface Notification {
  message: string;
  type: string | undefined;
}

/**
 * The parts of Pi's extension API and context that inline skills use.
 * Everything the extension shows or registers is recorded for the test to read.
 */
export interface FakeHost {
  /** The commands `pi.getCommands()` returns. */
  commands: SlashCommandInfo[];
  notifications: Notification[];
  /** The prompt editor text. */
  editorText: string;
  /** The editor factory that `ctx.ui.getEditorComponent()` returns. */
  previousEditor: EditorFactory | undefined;
  /** The factory the extension passed to `ctx.ui.setEditorComponent()`. */
  editorFactory: EditorFactory | undefined;
  /** The provider built from Pi's provider by the extension's factory. */
  autocomplete: AutocompleteProvider | undefined;
  ctx: ExtensionContext;
  /** Run the extension's `session_start` handler. */
  startSession(): Promise<void>;
  /** Run the extension's `input` handler, as Pi does when a prompt is submitted. */
  submit(text: string, source?: InputEvent["source"]): Promise<InputEventResult | undefined>;
}

/** A skill command as `pi.getCommands()` returns it. */
export function skillCommand(name: string, path: string, description?: string): SlashCommandInfo {
  return {
    name: `skill:${name}`,
    description,
    source: "skill",
    sourceInfo: { path, source: "local", scope: "user", origin: "top-level" },
  };
}

/**
 * Load the inline skills extension into a fake host.
 *
 * @param baseProvider - Pi's own autocomplete provider that the extension wraps.
 */
export function createFakeHost(
  options: {
    commands?: SlashCommandInfo[];
    mode?: ExtensionContext["mode"];
    previousEditor?: EditorFactory;
    baseProvider?: AutocompleteProvider;
  } = {},
): FakeHost {
  const handlers = new Map<string, Handler[]>();

  const host: FakeHost = {
    commands: options.commands ?? [],
    notifications: [],
    editorText: "",
    previousEditor: options.previousEditor,
    editorFactory: undefined,
    autocomplete: undefined,
    ctx: undefined as unknown as ExtensionContext,
    async startSession() {
      await emit("session_start", { type: "session_start", reason: "startup" });
    },
    async submit(text, source = "interactive") {
      const event: InputEvent = { type: "input", text, source };
      return (await emit("input", event)) as InputEventResult | undefined;
    },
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
        host.autocomplete = factory(options.baseProvider ?? emptyProvider());
      },
      getEditorComponent: () => host.previousEditor,
      setEditorComponent(factory: EditorFactory | undefined) {
        host.editorFactory = factory;
      },
    },
  };
  host.ctx = ctx as unknown as ExtensionContext;

  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    getCommands: () => host.commands,
  };

  async function emit(event: string, payload: unknown): Promise<unknown> {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) {
      result = await handler(payload, host.ctx);
    }
    return result;
  }

  inlineSkills(pi as unknown as ExtensionAPI);
  return host;
}

/** Pi's provider when a test does not need its suggestions. */
function emptyProvider(): AutocompleteProvider {
  return {
    getSuggestions: async () => null,
    applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
  };
}

/** Options for a fake editor. */
export interface FakeEditorOptions {
  /** Leave out the private `requestAutocomplete()`, as a future Pi might. */
  withoutRequestAutocomplete?: boolean;
}

/** A single-line editor that records calls to its private `requestAutocomplete()`. */
export interface FakeEditor extends EditorComponent {
  autocompleteRequests: { force: boolean; explicitTab: boolean }[];
  /** What `isShowingAutocomplete()` returns. */
  showingAutocomplete: boolean;
}

/**
 * A fake of Pi's editor: typed text is inserted at the cursor, `\x7f` deletes before it,
 * and other control keys, such as Escape, change nothing.
 */
export function createFakeEditor(options: FakeEditorOptions = {}): FakeEditor {
  let text = "";
  let col = 0;

  const editor = {
    autocompleteRequests: [] as { force: boolean; explicitTab: boolean }[],
    showingAutocomplete: false,
    render: () => [text],
    invalidate() {},
    getText: () => text,
    setText(value: string) {
      text = value;
      col = value.length;
    },
    handleInput(data: string) {
      if (data === "\x7f") {
        text = text.slice(0, Math.max(0, col - 1)) + text.slice(col);
        col = Math.max(0, col - 1);
      } else if (!data.startsWith("\x1b")) {
        text = text.slice(0, col) + data + text.slice(col);
        col += data.length;
      }
    },
    getLines: () => [text],
    getCursor: () => ({ line: 0, col }),
    isShowingAutocomplete: () => editor.showingAutocomplete,
    requestAutocomplete(request: { force: boolean; explicitTab: boolean }) {
      editor.autocompleteRequests.push(request);
    },
  };

  if (options.withoutRequestAutocomplete) Reflect.deleteProperty(editor, "requestAutocomplete");
  return editor;
}

/** Build the editor through the factory the extension installed, as Pi does. */
export function createEditor(host: FakeHost): EditorComponent {
  const factory = host.editorFactory;
  if (!factory) throw new Error("The extension did not set an editor component.");
  return factory(...([undefined, undefined, undefined] as unknown as Parameters<EditorFactory>));
}

/** Type each character into the editor, one key at a time. */
export function typeText(editor: EditorComponent, text: string): void {
  for (const character of text) editor.handleInput(character);
}
