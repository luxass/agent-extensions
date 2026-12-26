# @luxass/pi-test-utils

Run a Pi extension in a real session without a live model. Pi loads the extension, validates tool arguments, runs tools, and dispatches commands and events. Your test supplies the model replies.

This private package is for workspace tests only. In the package under test, declare `"@luxass/pi-test-utils": "workspace:*"` in `devDependencies`.

## Test a tool call

This example runs in `packages/pi/schedule/test/`. Each row gets its own session and script.

```ts
import { createTestPi, scriptedProvider, toolCall } from "@luxass/pi-test-utils";
import { expect, it } from "vitest";

import schedule from "../src/index.ts";

it.each([
  { name: "tea", delay: "5m", prompt: "Check the tea" },
  { name: "bread", delay: "1h", prompt: "Check the bread" },
])("schedules and lists $name", async (job) => {
  const provider = scriptedProvider([
    toolCall("schedule_job", job),
    ({ lastToolResult }) => {
      expect(lastToolResult?.isError).toBe(false);
      return toolCall("list_scheduled_jobs", {});
    },
    "Done.",
  ]);
  await using pi = await createTestPi({ extensions: [schedule], provider });
  const run = await pi.prompt(`Schedule ${job.name} and list my jobs.`);
  expect(run.toolResults.at(-1)?.text).toContain(job.prompt);
  expect(provider.requests).toHaveLength(3);
});
```

## Script replies

Each model request consumes one step. A tool call usually leads to another request. End the script with a text reply unless the turn stops earlier.

- A string gives the assistant a text reply.
- `toolCall(name, args)` asks Pi to run a tool. If validation or execution fails, the model gets a tool result with `isError: true`.
- `providerError(message)` returns an assistant message with `stopReason: "error"`. Use it to test provider failures.
- A sync or async callback receives `{ messages, tools, lastToolResult }` and returns one of these replies. If an assertion fails, Vitest receives the original error.

A script belongs to one session. An unexpected request fails the test. Disposal reports unused steps. If a command must not request a reply, omit `provider`.

## Inspect the session

`await pi.prompt(text)` waits for Pi to settle. It returns `events` and `toolResults` for that prompt only. Each result includes the tool name, call ID, arguments (`args`), text, and error flag. `provider.requests` records the messages and tools visible to the model across prompts. It does not record request credentials. Use `pi.session` to inspect the Pi SDK session and its history.

Pi runs in print mode with temporary project and agent directories. It keeps history, credentials, and settings in memory. It loads only the supplied extension factories. Built-in tools, retries, cache warming, and automatic compaction are off by default. Extensions still run real code. Use focused fakes for external services and interactive UI tests.

Use `await using` so that Pi aborts unfinished work, runs shutdown hooks, and removes temporary files even if the test fails. If you need to close the session early, call `await pi.dispose()`.
