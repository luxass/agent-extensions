import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";

import { gitPolicy } from "./git/policy.ts";

const BLOCK_REASON =
  "BLOCKED: --no-verify is not allowed. Git hooks exist for a reason. " +
  "Do not attempt to bypass them. Instead: fix the underlying issue that " +
  "is causing the hook to fail, or ask the user for help.";

const SIGNING_POLICY = `Git signing policy:
Preserve the user's configured commit signing behavior for commits and rebases.
Never disable or bypass signing with --no-gpg-sign, commit.gpgsign=false, false boolean equivalents, configuration removal, or environment overrides.
Do not change signing keys, signing programs, or signing configuration to work around a failure.
If signing fails, stop and ask the user for help. Do not retry with signing disabled.
Do not force signing in repositories where the user has not enabled it.`;

const SIGNING_BLOCK_REASON =
  "BLOCKED: Disabling Git commit signing is not allowed. Preserve the user's signing settings. " +
  "If signing fails, stop and ask the user for help instead of retrying without signing.";

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.git_signing_policy = SIGNING_POLICY;
  });

  pi.on("tool_call", (event) => {
    if (!isToolCallEventType("bash", event)) return undefined;
    const decision = gitPolicy(event.input.command);
    if ("block" in decision) {
      return {
        block: true,
        reason: decision.block === "signing" ? SIGNING_BLOCK_REASON : BLOCK_REASON,
      };
    }
    event.input.command = decision.command;
    return undefined;
  });
}
