import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { createRotation } from "./rotation.ts";
import { whimsicalSettings } from "./settings.ts";

export default function whimsical(pi: ExtensionAPI): void {
  let rotation: ReturnType<typeof createRotation>;

  pi.on("session_start", () => {
    rotation = createRotation(whimsicalSettings(pi.getSettings?.()), Math.random);
  });

  pi.on("turn_start", (_turn, ctx) => {
    ctx.ui.setWorkingMessage(rotation.continueStory() ?? rotation.next());
  });

  pi.on("agent_end", (_event, ctx) => {
    ctx.ui.setWorkingMessage();
  });

  pi.on("session_shutdown", (_event, ctx) => {
    ctx.ui.setWorkingMessage();
  });
}
