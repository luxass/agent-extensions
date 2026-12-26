import { createTestPi, scriptedProvider, toolCall } from "@luxass/pi-test-utils";
import { expect, it } from "vitest";

import schedule from "../src/index.ts";

const tea = { name: "tea", delay: "5m", prompt: "Check the tea" };

it("the model can schedule a job and list it in the same prompt", async () => {
  const provider = scriptedProvider([
    toolCall("schedule_job", tea),
    ({ lastToolResult }) => {
      expect(lastToolResult).toMatchObject({ toolName: "schedule_job", isError: false });
      return toolCall("list_scheduled_jobs", {});
    },
    "Done.",
  ]);
  await using pi = await createTestPi({ extensions: [schedule], provider });
  const run = await pi.prompt("Schedule tea in five minutes and list my jobs.");
  const tools = provider.requests[0]?.tools.map((tool) => tool.name);
  expect(tools).toContain("schedule_job");
  expect(tools).toContain("list_scheduled_jobs");
  expect(run.toolResults).toMatchObject([
    { toolName: "schedule_job", args: tea, isError: false },
    { toolName: "list_scheduled_jobs", args: {}, isError: false },
  ]);
  expect(run.toolResults[0]?.text).toContain("runs when this session is next open in the terminal");
  expect(run.toolResults[1]?.text).toContain(tea.prompt);
});

it.each([
  {
    invalid: { name: tea.name, delay: tea.delay },
    error: /\bprompt\b.*(?:missing|required)|(?:missing|required).*\bprompt\b/is,
  },
  { invalid: { ...tea, delay: "soon" }, error: /delay "soon" is not a duration/ },
])("the model can correct $invalid after a tool error", async ({ invalid, error }) => {
  const provider = scriptedProvider([
    toolCall("schedule_job", invalid),
    ({ lastToolResult }) => {
      expect(lastToolResult?.isError).toBe(true);
      const block = lastToolResult?.content[0];
      if (block?.type !== "text") expect.fail("Expected a scheduling error");
      expect(block.text).toMatch(error);
      return toolCall("schedule_job", tea);
    },
    toolCall("list_scheduled_jobs", {}),
    "Corrected.",
  ]);
  await using pi = await createTestPi({ extensions: [schedule], provider });
  const run = await pi.prompt("Schedule a reminder to check the tea.");
  expect(run.toolResults).toMatchObject([
    { toolName: "schedule_job", args: invalid, isError: true },
    { toolName: "schedule_job", args: tea, isError: false },
    { toolName: "list_scheduled_jobs", isError: false },
  ]);
  expect(run.toolResults[2]?.text.split("\n")).toHaveLength(1);
  expect(run.toolResults[2]?.text).toContain(tea.prompt);
});
