import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { provideSessionPins } from "@luxass/message-browser";

import {
  pinMessages,
  PIN_ENTRY,
  resolvePinMessage,
  sessionPinChanges,
  type PinMessage,
} from "./pin-messages.ts";
import { createPinOverlay } from "./pin-overlay.ts";

function messages(ctx: ExtensionContext): PinMessage[] {
  return pinMessages(ctx.sessionManager.getEntries());
}

function status(ctx: ExtensionContext, count?: number): void {
  if (ctx.mode !== "tui") return;
  count ??= sessionPinChanges(ctx.sessionManager.getEntries()).size;
  ctx.ui.setStatus(
    "pi-pin",
    count ? `${count} ${count === 1 ? "pin" : "pins"} · /pins` : undefined,
  );
}

function isAssistantReply(entry: SessionEntry): boolean {
  return (
    entry.type === "message" &&
    entry.message.role === "assistant" &&
    entry.message.content.some((block) => block.type === "text" && block.text.trim().length > 0)
  );
}

function lastReply(ctx: ExtensionContext): PinMessage {
  const branch = ctx.sessionManager.getBranch();
  const entry = branch.findLast(isAssistantReply);
  const message = entry && messages(ctx).find((candidate) => candidate.id === entry.id);
  if (!message) throw new Error("No completed assistant reply to pin in this branch.");
  return message;
}

function recentMessage(ctx: ExtensionContext, position: number): PinMessage {
  if (!Number.isSafeInteger(position) || position < 1)
    throw new Error("Use a positive whole number: /pin 1 pins the latest conversation message.");

  const available = new Map(messages(ctx).map((message) => [message.id, message]));
  const conversation = ctx.sessionManager.getBranch().filter((entry) => {
    if (entry.type !== "message" || !available.has(entry.id)) return false;
    if (entry.message.role === "user") return true;
    return isAssistantReply(entry);
  });
  const entry = conversation.at(-position);
  if (!entry)
    throw new Error(
      `Only ${conversation.length} conversation messages are available in this branch. Run /pin to choose a message.`,
    );
  return available.get(entry.id)!;
}

function pinTarget(ctx: ExtensionContext, selector: string): PinMessage {
  if (selector === "last") return lastReply(ctx);
  if (/^-?\d+$/.test(selector)) return recentMessage(ctx, Number(selector));
  const id = selector.startsWith("id:") ? selector.slice(3) : selector;
  if (!id) throw new Error("Specify a message ID after id:. Run /pin to choose a message.");
  return resolvePinMessage(messages(ctx), id);
}

export default function pin(pi: ExtensionAPI) {
  function save(ctx: ExtensionContext, message: PinMessage, pinned: boolean, label?: string): void {
    if (message.pinned === pinned && (label === undefined || message.label === label)) {
      ctx.ui.notify(pinned ? `Already pinned: ${message.id}` : `Not pinned: ${message.id}`, "info");
      return;
    }

    pi.appendEntry(PIN_ENTRY, {
      targetId: message.id,
      pinned,
      label: pinned ? label || message.label : undefined,
    });
    status(ctx);
    ctx.ui.notify(`${pinned ? "Pinned" : "Unpinned"}: ${message.id}`, "info");
  }

  async function browse(
    ctx: ExtensionCommandContext,
    pinnedOnly: boolean,
    initialId?: string,
  ): Promise<void> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify(
        "The pin popup requires interactive Pi. Use /pin <id> or /unpin <id>.",
        "warning",
      );
      return;
    }
    const available = messages(ctx);
    const selected = initialId
      ? resolvePinMessage(
          available.filter((message) => message.pinned),
          initialId,
        )
      : undefined;
    await ctx.ui.custom<void>(
      (tui, theme, keybindings, done) =>
        createPinOverlay({
          tui,
          theme,
          keybindings,
          messages: available,
          pinnedOnly,
          initialId: selected?.id,
          copy: copyToClipboard,
          save(change, count) {
            pi.appendEntry(PIN_ENTRY, change);
            status(ctx, count);
          },
          done,
        }),
      {
        overlay: true,
        blocked: { kind: "question", message: "Browse session messages" },
        overlayOptions: { width: "92%", maxHeight: "85%", anchor: "center", margin: 1 },
      },
    );
  }

  pi.registerCommand("pin", {
    description:
      "Pin a message: /pin opens picker; /pin <number>, /pin last, or /pin <id> [label] pins directly",
    handler: async (args, ctx) => {
      try {
        const input = args.trim();
        if (!input) {
          await browse(ctx, false);
          return;
        }
        const [id, ...words] = input.split(/\s+/);
        const message = pinTarget(ctx, id!);
        save(ctx, message, true, words.join(" ") || undefined);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });

  pi.registerCommand("pins", {
    description: "Open saved messages in a popup; /pins <id> opens one directly",
    handler: async (args, ctx) => {
      try {
        await browse(ctx, true, args.trim());
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });

  pi.registerCommand("unpin", {
    description: "Remove a saved message: /unpin <id>",
    handler: async (args, ctx) => {
      const id = args.trim();
      if (!id) {
        ctx.ui.notify("Use /unpin <id>, or open /pins and press Ctrl+P on a message.", "info");
        return;
      }
      try {
        save(ctx, resolvePinMessage(messages(ctx), id), false);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  });

  pi.registerShortcut("alt+shift+p", {
    description: "Pin the latest completed assistant reply",
    handler: (ctx) => {
      try {
        save(ctx, lastReply(ctx), true);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
      }
    },
  });

  let active: ExtensionContext | undefined;
  pi.on("session_start", (_event, ctx) => {
    active = ctx;
    status(ctx);
  });
  pi.on("session_shutdown", () => {
    active = undefined;
  });

  provideSessionPins(pi.events, (sessionId) => {
    const ctx = active;
    if (!ctx || ctx.sessionManager.getSessionId() !== sessionId) return undefined;
    const ids = new Set(sessionPinChanges(ctx.sessionManager.getEntries()).keys());
    return {
      ids,
      toggle(entryId) {
        if (ctx !== active || ctx.sessionManager.getSessionId() !== sessionId)
          throw new Error("Cannot change a pin after switching sessions.");
        const entry = ctx.sessionManager.getEntry(entryId);
        if (!entry || !pinMessages([entry]).length) throw new Error("Cannot pin this message.");
        const pinned = !ids.has(entryId);
        pi.appendEntry(PIN_ENTRY, { targetId: entryId, pinned });
        if (pinned) ids.add(entryId);
        else ids.delete(entryId);
        status(ctx, ids.size);
      },
    };
  });
  pi.on("session_tree", (_event, ctx) => status(ctx));
}
