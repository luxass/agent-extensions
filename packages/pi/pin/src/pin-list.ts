import { pinDisplayText, type PinChange, type PinMessage } from "./pin-messages.ts";

export type SavePin = (change: PinChange, count: number) => void;

export class PinList {
  includeTools = false;
  readonly conversationCount: number;
  readonly messages: PinMessage[];
  pinnedOnly: boolean;
  pinCount: number;
  visible: PinMessage[] = [];
  index = 0;
  private query = "";
  private lastAllId?: string;
  private readonly searchText = new Map<string, string>();

  constructor(messages: PinMessage[], pinnedOnly: boolean, initialId?: string) {
    this.messages = messages;
    this.pinnedOnly = pinnedOnly;
    this.conversationCount = messages.filter((message) => !message.isTool).length;
    this.pinCount = messages.filter((message) => message.pinned).length;
    this.refresh(initialId);
  }

  get selected() {
    return this.visible[this.index];
  }

  move(delta: number) {
    this.index = Math.max(0, Math.min(this.index + delta, this.visible.length - 1));
  }

  filter(query: string) {
    const selectedId = this.selected?.id;
    this.query = query.trim().toLowerCase();
    this.index = 0;
    this.refresh(selectedId);
  }

  switchTab() {
    if (!this.pinnedOnly) this.lastAllId = this.selected?.id;
    const id = this.selected?.id ?? this.lastAllId;
    this.pinnedOnly = !this.pinnedOnly;
    this.index = 0;
    this.refresh(id);
  }

  toggleTools() {
    this.includeTools = !this.includeTools;
    this.refresh(this.selected?.id);
  }

  toggle(save: SavePin) {
    const message = this.selected;
    if (message) this.update(message, !message.pinned, undefined, save);
  }

  label(value: string, save: SavePin) {
    const message = this.selected;
    if (!message) return;
    const label = value.trim() || undefined;
    if (message.pinned && message.label === label) return;
    this.update(message, true, label, save);
  }

  private update(message: PinMessage, pinned: boolean, label: string | undefined, save: SavePin) {
    const nextCount = this.pinCount + Number(pinned) - Number(message.pinned);
    // Persist first so an unsuccessful write never shows a saved pin.
    save({ targetId: message.id, pinned, label }, nextCount);
    this.pinCount = nextCount;
    message.pinned = pinned;
    message.label = label;
    this.refresh(message.id);
  }

  private refresh(id?: string) {
    this.visible = this.messages.filter((message) => {
      if (this.pinnedOnly && !message.pinned) return false;
      if (!this.pinnedOnly && !this.includeTools && message.isTool) return false;
      if (!this.query) return true;
      let text = this.searchText.get(message.id);
      if (text === undefined) {
        text = pinDisplayText(`${message.role} ${message.id} ${message.text}`).toLowerCase();
        this.searchText.set(message.id, text);
      }
      return (
        text.includes(this.query) || Boolean(message.label?.toLowerCase().includes(this.query))
      );
    });
    const found = id ? this.visible.findIndex((message) => message.id === id) : -1;
    if (found >= 0) this.index = found;
    else this.move(0);
  }
}
