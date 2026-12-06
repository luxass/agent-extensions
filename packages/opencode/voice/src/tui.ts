import * as Plugin from "@opencode/plugin/tui/plugin";

import { setupVoice } from "./voice.ts";

export default Plugin.define({
  id: "opencode-voice.cli",
  setup: (ctx) => setupVoice(ctx),
});
