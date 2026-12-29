import { stripVTControlCharacters } from "node:util";

import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, matchesKey, type KeybindingsManager } from "@earendil-works/pi-tui";

import { answerText, type BtwState } from "./session.ts";
import type { BtwOverrides } from "./settings.ts";

export interface BtwControls {
  state: BtwState;
  keybindings: KeybindingsManager;
  getModels: () => Model<Api>[];
  getModel: () => Model<Api> | undefined;
  onChange: (change: BtwOverrides) => void;
  copy?: (text: string) => Promise<void>;
}

interface Choice {
  label: string;
  select: () => void;
}

export function createControls(
  { state, keybindings, getModels, getModel, onChange, copy = copyToClipboard }: BtwControls,
  render: () => void,
) {
  let status = "";
  let menu: { title: string; filter: Input; choices: Choice[]; index: number } | undefined;

  async function copyText(text: string) {
    if (!text) {
      status = "No completed answer to copy";
      return;
    }
    try {
      await copy(text);
      status = "Copied to clipboard";
    } catch {
      status = "Could not copy to clipboard";
    }
    render();
  }

  function open(title: string, choices: Choice[]) {
    menu = { title, filter: new Input(), choices, index: 0 };
  }

  function copyMenu() {
    if (!state.thread.length) {
      status = "No completed messages to copy";
      return;
    }
    const messages = state.thread.flatMap(({ question, answer }, index) => [
      { label: `Question ${index + 1}`, text: question },
      { label: `Answer ${index + 1}`, text: answerText(answer) },
    ]);
    open("Copy", [
      {
        label: "Whole thread",
        select: () =>
          void copyText(messages.map(({ label, text }) => `## ${label}\n\n${text}`).join("\n\n")),
      },
      ...messages.toReversed().map(({ label, text }) => ({
        label: label + ": " + stripVTControlCharacters(text).replace(/\s+/g, " ").slice(0, 160),
        select: () => void copyText(text),
      })),
    ]);
  }

  function choices() {
    return menu ? fuzzyFilter(menu.choices, menu.filter.getValue(), (item) => item.label) : [];
  }

  function handleInput(data: string): boolean {
    status = "";
    if (menu) {
      if (keybindings.matches(data, "tui.select.cancel")) menu = undefined;
      else if (keybindings.matches(data, "tui.select.confirm")) {
        const choice = choices()[menu.index];
        if (choice) {
          menu = undefined;
          choice.select();
        }
      } else if (keybindings.matches(data, "tui.select.up"))
        menu.index = Math.max(0, menu.index - 1);
      else if (keybindings.matches(data, "tui.select.down"))
        menu.index = Math.max(0, Math.min(choices().length - 1, menu.index + 1));
      else {
        menu.filter.handleInput(data);
        menu.index = 0;
      }
    } else if (matchesKey(data, "alt+c")) {
      const last = state.thread.at(-1);
      void copyText(last ? answerText(last.answer) : "");
    } else if (matchesKey(data, "alt+l")) copyMenu();
    else if (matchesKey(data, "alt+m") || matchesKey(data, "alt+t")) {
      const model = getModel();
      if (state.busy) status = "Wait for the answer or press Esc to stop it";
      else if (matchesKey(data, "alt+m")) {
        open("BTW model", [
          { label: "Use default model", select: () => onChange({ model: undefined }) },
          ...getModels().map(({ provider, id }) => {
            const ref = provider + "/" + id;
            return { label: ref, select: () => onChange({ model: ref }) };
          }),
        ]);
      } else if (model) {
        open("BTW thinking", [
          { label: "Use default thinking", select: () => onChange({ thinking: undefined }) },
          ...getSupportedThinkingLevels(model).map((thinking) => ({
            label: thinking,
            select: () => onChange({ thinking }),
          })),
        ]);
      } else status = "Choose a model first";
    } else return false;
    render();
    return true;
  }

  return {
    handleInput,
    choices,
    get menu() {
      return menu;
    },
    get status() {
      return status;
    },
  };
}
