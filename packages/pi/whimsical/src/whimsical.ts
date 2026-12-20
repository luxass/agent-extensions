import { calculateContextTokens, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { createPicker } from "./picker.ts";
import { whimsicalSettings } from "./settings.ts";

export default function whimsical(pi: ExtensionAPI): void {
  let pick: ReturnType<typeof createPicker>;
  let tokens: number | undefined;
  let event: string | undefined;
  let compactions = 0;
  let tools = 0;
  let failures = 0;
  let reads = 0;
  let edits = 0;

  pi.on("session_start", ({ reason }) => {
    pick = createPicker(whimsicalSettings(pi.getSettings?.()));
    tokens = undefined;
    event = reason === "resume" ? "Previously, on Pi..." : undefined;
    compactions = 0;
    tools = 0;
    failures = 0;
    reads = 0;
    edits = 0;
  });

  // Use reported usage rather than asking Pi to project the full session on every turn.
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    tokens =
      message.stopReason === "error" || message.stopReason === "aborted"
        ? undefined
        : calculateContextTokens(message.usage) || undefined;
  });

  pi.on("session_compact", () => {
    tokens = undefined;
    compactions++;
    event =
      compactions === 1
        ? "Where did we leave that bookmark?"
        : "Another chapter in the pocket edition...";
  });

  pi.on("model_select", ({ source }) => {
    if (source === "restore") return;
    tokens = undefined;
    event = "Trying on a different thinking cap...";
  });

  pi.on("tool_execution_end", ({ toolName, isError }) => {
    tools++;
    failures = isError ? failures + 1 : 0;
    if (failures === 3) event = "Looking for a different angle...";
    else if (toolName === "read" && ++reads === 10)
      event = "Getting familiar with the neighborhood...";
    else if (toolName === "edit" && ++edits === 10)
      event = "Leaving tiny pencil marks everywhere...";
    else if (tools === 20) event = "A little further down the rabbit hole...";
  });

  pi.on("turn_start", (_turn, ctx) => {
    ctx.ui.setWorkingMessage(
      pick({ date: new Date(), tokens, contextWindow: ctx.model?.contextWindow, event }),
    );
    event = undefined;
  });

  pi.on("agent_end", (_event, ctx) => {
    ctx.ui.setWorkingMessage();
  });

  pi.on("session_shutdown", (_event, ctx) => {
    ctx.ui.setWorkingMessage();
  });
}
