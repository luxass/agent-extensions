import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { reduceSummaryInput } from "../src/summary-budget.ts";

type Context = Parameters<typeof reduceSummaryInput>[0];
type Preparation = Parameters<typeof reduceSummaryInput>[1];
type Transcript = Preparation["messagesToSummarize"];

function reduce(messages: Transcript, split = false) {
  const conversation = serializeConversation(convertToLlm(messages));
  const text = split
    ? `# Conversation\n${conversation}\n\n# Instructions\nSummarize.`
    : `<conversation>\n${conversation}\n</conversation>\n\nSummarize.`;
  const prompt: Context["messages"] = [
    { role: "system", content: "System", timestamp: 0 },
    { role: "user", content: [{ type: "text", text }], timestamp: 1 },
  ];
  return reduceSummaryInput(
    { messages: prompt } as Context,
    {
      firstKeptEntryId: "next",
      messagesToSummarize: split ? [] : messages,
      turnPrefixMessages: split ? messages : [],
      isSplitTurn: split,
      tokensBefore: 3000,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 1024, keepRecentTokens: 100 },
    },
    1600,
  );
}

const constraint = `Only edit ${"a".repeat(4000)}. Do not commit.`;
const user = { role: "user" as const, content: constraint, timestamp: 1 };
const output = `start${"b".repeat(5000)}end`;
const bash = {
  role: "bashExecution" as const,
  command: "ls",
  output,
  exitCode: 0,
  cancelled: false,
  truncated: false,
  timestamp: 2,
};
const synthetic: Transcript = [
  { role: "custom", customType: "note", display: false, content: output, timestamp: 2 },
  bash,
  { role: "branchSummary", fromId: null, summary: output, timestamp: 2 },
];

for (const message of synthetic) {
  it(`${message.role} cannot displace the latest user constraint`, () => {
    const reduced = reduce([{ ...bash, excludeFromContext: true }, user, message]);
    const prompt = reduced?.messages[1];
    if (!(prompt?.role === "user" && Array.isArray(prompt.content)))
      expect.fail("Expected a user prompt with content blocks");
    const block = prompt.content[0];
    if (block?.type !== "text") expect.fail("Expected text content");
    expect(block.text).toContain(constraint);
    expect(block.text).toContain("[message shortened]");
  });
}

it("declines a split-turn reduction when the user constraint alone exceeds the target", () => {
  expect(
    reduce(
      [
        { ...user, content: constraint.repeat(2) },
        { ...bash, output: "done" },
      ],
      true,
    ),
  ).toBeUndefined();
});
