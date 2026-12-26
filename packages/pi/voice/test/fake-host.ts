import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { createVoiceFakes } from "../../../shared/pi-test-utils/test/voice-fakes.ts";
import { createVoiceExtension } from "../src/index.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type Command = Parameters<ExtensionAPI["registerCommand"]>[1];

export function createFakeHost() {
  const { recorder, transcribers, dependencies } = createVoiceFakes();
  const commands = new Map<string, Command>();
  const handlers = new Map<string, Handler[]>();
  const pasted: string[] = [];
  const answers: string[] = [];

  const ctx = {
    hasUI: true,
    ui: {
      setStatus() {},
      notify() {},
      pasteToEditor(text: string) {
        pasted.push(text);
      },
      select: async () => answers.shift(),
      input: async () => answers.shift(),
      confirm: async () => false,
    },
  } as unknown as ExtensionCommandContext;

  const pi = {
    registerShortcut() {},
    registerCommand(name: string, options: Command) {
      commands.set(name, options);
    },
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  } as unknown as ExtensionAPI;

  createVoiceExtension(dependencies)(pi);
  return {
    recorder,
    transcribers,
    pasted,
    async command(args: string, ...replies: string[]) {
      const command = commands.get("voice");
      if (!command) throw new Error("The extension did not register /voice.");
      answers.push(...replies);
      await command.handler(args, ctx);
    },
    async shutdown() {
      for (const handler of handlers.get("session_shutdown") ?? []) {
        await handler({ type: "session_shutdown", reason: "quit" }, ctx);
      }
    },
  };
}
