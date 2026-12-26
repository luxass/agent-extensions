import { createTestPi, scriptedProvider } from "@luxass/pi-test-utils";
import { expect, it } from "vitest";

import questions from "../src/index.ts";

it("print mode registers ask_questions but hides it from the model", async () => {
  const provider = scriptedProvider(["Which option do you prefer?"]);
  await using pi = await createTestPi({ extensions: [questions], provider });
  expect(pi.session.getAllTools().map((tool) => tool.name)).toContain("ask_questions");
  await pi.prompt("Ask me to choose an option.");
  expect(provider.requests[0]?.tools.map((tool) => tool.name)).not.toContain("ask_questions");
});
