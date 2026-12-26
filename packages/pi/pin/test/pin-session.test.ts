import { createTestPi, scriptedProvider } from "@luxass/pi-test-utils";
import { expect, it } from "vitest";

import pin from "../src/index.ts";
import { PIN_ENTRY } from "../src/pin-messages.ts";

it("/pin last saves the latest assistant reply without another model request", async () => {
  const provider = scriptedProvider(["First draft.", "Final draft."]);
  await using pi = await createTestPi({ extensions: [pin], provider });
  await pi.prompt("Write a draft.");
  await pi.prompt("Revise it.");
  const history = pi.session.sessionManager;
  const reply = history
    .getBranch()
    .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
  if (!reply) expect.fail("Expected an assistant reply");
  expect(reply).toMatchObject({ message: { content: [{ type: "text", text: "Final draft." }] } });

  await pi.prompt("/pin last");
  expect(history.getEntries().at(-1)).toMatchObject({
    type: "custom",
    customType: PIN_ENTRY,
    data: { targetId: reply.id, pinned: true },
  });
  expect(provider.requests).toHaveLength(2);
});
