import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSessionContext, convertToLlm } from "@earendil-works/pi-coding-agent";

import { assistant, compactionHost, timestamp, user } from "./compaction-host.ts";

test("changing the thinking level invalidates the captured prompt and in-flight summary", async () => {
  const host = compactionHost();
  assert.equal(host.turn(), undefined);
  await host.emit("thinking_level_select", { previousLevel: "low", level: "high" });
  assert.ok(host.requests[0]?.signal.aborted);
  await host.reply("## Goal\nOld variant");
  assert.equal(await host.compact(), undefined);
});

test("five consecutive checkpoints carry identifiers into Pi's next model input", async () => {
  const host = compactionHost({ contextWindow: 500000, reserves: {} });
  const codes: string[] = [];
  let previous = "b";
  for (const code of ["JADE-614", "PLUM-836", "ROSE-371", "DUNE-925", "FERN-408"]) {
    const response = `response-${code}`;
    host.branch.push(user(code, previous), assistant(response, code, 424999));
    host.usage.tokens = 425000;
    const pending = host.turn();
    const request = host.requests.at(-1);
    assert.ok(request);
    codes.push(code);
    assert.equal(host.requests.length, codes.length);
    for (const expected of codes) assert.ok(request.prompt.includes(expected));

    // Control the summary so this isolates reconstruction, not model recall.
    await host.reply(`## Goal\nPreserve ${codes.join(", ")}`);
    const draft = (await pending)?.entries?.[0];
    assert.ok(draft?.type === "compaction");
    assert.equal(draft.firstKeptEntryId, response);
    previous = `saved-${code}`;
    host.branch.push({
      ...draft,
      id: previous,
      parentId: response,
      timestamp,
      firstKeptEntryId: response,
      tokensBefore: host.usage.tokens,
      fromHook: true,
    });
    await host.emit("agent_end");

    const input = convertToLlm(buildSessionContext(host.branch).messages);
    assert.equal(input.length, 2);
    assert.equal(input[1]?.role, "assistant");
    for (const expected of codes) assert.ok(JSON.stringify(input[0]?.content).includes(expected));
  }
});
