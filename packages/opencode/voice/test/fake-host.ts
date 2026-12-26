import type { Context } from "@opencode/plugin/tui/plugin";

import { createVoiceFakes } from "../../../shared/pi-test-utils/test/voice-fakes.ts";
import { setupVoice } from "../src/voice.ts";

interface Toast {
  message: string;
  variant: string | undefined;
}

interface Command {
  id: string;
  run: (args?: string) => Promise<void> | void;
}

export function createFakeHost() {
  const { recorder, transcribers, dependencies } = createVoiceFakes();
  const commands = new Map<string, Command>();
  const copied: string[] = [];
  const toasts: Toast[] = [];
  const answers: string[] = [];

  const ctx = {
    options: {},
    storage: {
      memory: (_key: string, { initial }: { initial: { text: string } }) => {
        const state = { ...initial };
        return [state, (update: (draft: { text: string }) => void) => update(state)];
      },
    },
    keymap: {
      layer(build: () => { commands: Command[] }) {
        for (const command of build().commands) commands.set(command.id, command);
      },
    },
    ui: {
      slot() {},
      toast: {
        show({ message, variant }: Toast) {
          toasts.push({ message, variant });
        },
      },
      dialog: {
        select: async () => answers.shift(),
        prompt: async () => answers.shift(),
        confirm: async () => false,
        alert: async () => undefined,
      },
    },
  } as unknown as Context;

  const cleanup = setupVoice(ctx, {
    ...dependencies,
    copyToClipboard: async (text) => {
      copied.push(text);
    },
  });
  return {
    recorder,
    transcribers,
    toasts,
    copied,
    shutdown: cleanup,
    async command(args: string, ...replies: string[]) {
      const command = commands.get("voice");
      if (!command) throw new Error("The plugin did not register /voice.");
      answers.push(...replies);
      await command.run(args);
    },
  };
}
