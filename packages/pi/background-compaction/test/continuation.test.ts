import { buildSessionContext, convertToLlm } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { compactionHost } from "./compaction-host.ts";
import { assistant, sessionEntry, user } from "./session-entries.ts";

it("changing the thinking level invalidates the captured prompt and in-flight summary", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  await host.emit("thinking_level_select", { previousLevel: "low", level: "high" });
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  await host.reply("## Goal\nOld variant");
  expect(await host.compact()).toBeUndefined();
});

it("five consecutive checkpoints carry identifiers into Pi's next model input", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  const codes: string[] = [];
  let previous = "b";
  for (const code of ["JADE-614", "PLUM-836", "ROSE-371", "DUNE-925", "FERN-408"]) {
    const response = `response-${code}`;
    host.branch.push(user(code, previous), assistant(response, code, 424999));
    host.usage.tokens = 425000;
    const pending = host.turn();
    const request = host.requests.at(-1);
    if (!request) expect.fail("Missing request");
    codes.push(code);
    expect(host.requests.length).toBe(codes.length);
    for (const expected of codes) expect(request.prompt).toContain(expected);

    // Control the summary so this isolates reconstruction, not model recall.
    await host.reply(`## Goal\nPreserve ${codes.join(", ")}`);
    const draft = (await pending)?.entries?.[0];
    if (draft?.type !== "compaction") expect.fail("Expected compaction content");
    expect(draft.firstKeptEntryId).toBe(response);
    previous = `saved-${code}`;
    host.branch.push({
      ...draft,
      ...sessionEntry(previous, response),
      firstKeptEntryId: response,
      tokensBefore: host.usage.tokens,
      fromHook: true,
    });
    await host.emit("agent_end");

    const input = convertToLlm(buildSessionContext(host.branch).messages);
    expect(input).toHaveLength(2);
    expect(input[1]?.role).toBe("assistant");
    for (const expected of codes) expect(JSON.stringify(input[0]?.content)).toContain(expected);
  }
});
