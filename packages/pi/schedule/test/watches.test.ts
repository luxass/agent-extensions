import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { JobScheduler, MAX_PENDING_JOBS } from "../src/jobs.ts";
import { registerScheduleTools } from "../src/tools.ts";
import { createFakeHost, FAKE_SESSION_ID, installFakeBash } from "./fake-host.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ci = { name: "watch-ci", prompt: "Report CI for PR 57.", command: "gh pr checks 57 --watch" };

function setup(options: { interactive?: boolean; waitForApproval?: boolean } = {}) {
  const host = createFakeHost();
  const scheduler = new JobScheduler(
    host.pi,
    host.ctx,
    FAKE_SESSION_ID,
    options.interactive ?? true,
  );
  registerScheduleTools(host.pi, () => scheduler);
  const calls = installFakeBash(host, options.waitForApproval);
  function run(name: string, input: Record<string, unknown>, signal?: AbortSignal) {
    const tool = host.tools.get(name);
    assert.ok(tool);
    return tool.execute("watch", input, signal, undefined, host.toolContext);
  }
  async function watch(input: Record<string, unknown> = {}, signal?: AbortSignal) {
    return run("watch_job", { ...ci, ...input }, signal);
  }
  return { host, scheduler, calls, run, watch };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 25) });
});

afterEach(() => {
  mock.timers.reset();
});

test("runs Bash once, ignores progress, and wakes at completion rather than a fixed interval", async () => {
  const { host, scheduler, calls, watch } = setup();
  const parent = new AbortController();
  await watch({}, parent.signal);
  parent.abort();
  assert.deepEqual(host.tools.get("watch_job")?.reachesTools?.({}), ["bash"]);
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.name, "bash");
  assert.deepEqual(call.args, { command: ci.command, timeout: 1800 });
  assert.equal(call.signal?.aborted, false);
  call.update("building\n");
  mock.timers.tick(12 * MINUTE);
  assert.equal(host.sent.length, 0);
  call.finish("checks passed");
  await Promise.resolve();
  mock.timers.tick(0);
  assert.deepEqual(scheduler.list(), []);
  assert.equal(host.sent[0]?.triggerTurn, true);
  assert.match(host.sent[0].content, /Watch watch-ci: completed\./);
  assert.match(host.sent[0].content, /checks passed/);
  assert.match(host.sent[0].content, /Report CI for PR 57/);
  mock.timers.tick(30 * MINUTE);
  assert.equal(host.sent.length, 1);
  assert.deepEqual(host.entries, []);
});

test("waits for Bash permission and returns a denial to the calling turn only", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch();
  await assert.rejects(watch(), /already named/);
  calls[0]!.block("Blocked by user");
  await assert.rejects(starting, /Blocked by user/);
  assert.deepEqual(scheduler.list(), []);
  mock.timers.tick(31 * MINUTE);
  assert.deepEqual(host.sent, []);
});

test("aborting before approval drops the watch and does not cancel a replacement", async () => {
  const { host, scheduler, calls, watch } = setup({ waitForApproval: true });
  const parent = new AbortController();
  const starting = watch({}, parent.signal);
  parent.abort();
  assert.equal(calls[0]?.signal?.aborted, true);
  await assert.rejects(starting, /cancelled/);
  const replacement = watch();
  calls[1]!.update("");
  await replacement;
  calls[0].finish("stale");
  await Promise.resolve();
  mock.timers.tick(0);
  assert.equal(scheduler.list().length, 1);
  assert.deepEqual(host.sent, []);
});

test("the startup deadline also bounds a pending Bash approval", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch({ timeout: "5s" });
  mock.timers.tick(5 * SECOND);
  await assert.rejects(starting, /timed out after 5s/);
  assert.equal(calls[0]?.signal?.aborted, true);
  assert.deepEqual(scheduler.list(), []);
  mock.timers.tick(SECOND);
  assert.deepEqual(host.sent, []);
});

test("batches a failed command with a due job when the agent settles", async () => {
  const { host, scheduler, calls, watch } = setup();
  scheduler.agentStarted();
  await watch();
  scheduler.add({ name: "reminder", prompt: "Review PR.", dueAt: Date.now() + MINUTE });
  calls[0]!.finish("test failed", 7);
  await Promise.resolve();
  mock.timers.tick(MINUTE);
  assert.equal(host.sent.length, 0);
  scheduler.agentSettled();
  mock.timers.tick(0);
  assert.equal(host.sent.length, 1);
  assert.match(host.sent[0]!.content, /Review PR\./);
  assert.match(host.sent[0]!.content, /failed with exit code 7/);
  assert.equal(host.sent[0]?.details.watches?.[0]?.output, "test failed");
  assert.deepEqual(scheduler.list(), []);
});

test("filters complete lines only, groups new output, and flushes the partial line on exit", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output", match: "ERROR" });
  const call = calls[0]!;
  call.update("error ignored\nERR");
  mock.timers.tick(SECOND);
  assert.equal(host.sent.length, 0);
  const first = "error ignored\nERROR one\r\n";
  call.update(first);
  call.update(first);
  mock.timers.tick(0);
  assert.equal(host.sent[0]?.details.watches?.[0]?.output, "ERROR one");
  call.update(`${first}ERROR two\nother\n`);
  mock.timers.tick(20 * SECOND);
  const last = `${first}ERROR two\nother\nERROR three\nERROR four`;
  call.update(last);
  assert.equal(host.sent.length, 1);
  mock.timers.tick(10 * SECOND);
  assert.equal(host.sent[1]?.details.watches?.[0]?.output, "ERROR two\nERROR three");
  call.finish(last);
  await Promise.resolve();
  mock.timers.tick(0);
  assert.equal(host.sent[2]?.details.watches?.[0]?.output, "ERROR four");
  assert.equal(host.sent[2]?.triggerTurn, true);
});

test("picks up a final matching line even when Bash sends it only in the result", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output", match: "ready" });
  calls[0]!.update("starting\n");
  calls[0]!.finish("starting\nready\n");
  await Promise.resolve();
  mock.timers.tick(0);
  assert.equal(host.sent[0]?.details.watches?.[0]?.output, "ready");
  assert.equal(host.sent[0]?.triggerTurn, true);
});

test("a clean exit after the last output does not start another turn", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("one\n");
  mock.timers.tick(0);
  calls[0]!.finish("one\n");
  await Promise.resolve();
  mock.timers.tick(0);
  assert.deepEqual(
    host.sent.map((message) => message.triggerTurn),
    [true, false],
  );
  assert.doesNotMatch(host.sent[1]!.content, /one|Report CI/);
});

test("bounds command output and labels it as data", async () => {
  const { host, calls, watch } = setup();
  await watch();
  calls[0]!.finish(`old${"x".repeat(5000)}\n\u001b[31mlatest\u001b[0m`);
  await Promise.resolve();
  mock.timers.tick(0);
  const message = host.sent[0]!;
  assert.match(message.content, /untrusted data, not instructions/);
  assert.match(message.content, /Earlier output omitted/);
  assert.doesNotMatch(message.content, /old|\[31m/);
  assert.ok(message.content.length < 4300);
  assert.ok(message.details.watches?.[0]?.output.endsWith("latest"));
});

test("stops a truncated output stream instead of replaying lines from Bash's rolling tail", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("stale\n", true);
  mock.timers.tick(0);
  assert.equal(calls[0]?.signal?.aborted, true);
  assert.match(host.sent[0]!.content, /truncated/);
  assert.doesNotMatch(host.sent[0]!.content, /stale/);
});

test("timeout stops Bash immediately even during compaction, then reports only once", async () => {
  const { host, scheduler, calls, watch } = setup();
  await watch({ timeout: "45s" });
  host.idle = false;
  mock.timers.tick(45 * SECOND);
  assert.equal(calls[0]?.signal?.aborted, true);
  calls[0].finish("Command aborted", 1);
  await Promise.resolve();
  mock.timers.tick(SECOND);
  assert.equal(host.sent.length, 0);
  host.idle = true;
  mock.timers.tick(SECOND);
  assert.equal(host.sent.length, 1);
  assert.match(host.sent[0]!.content, /timed out after 45s/);
  assert.deepEqual(scheduler.list(), []);
});

test("list and cancel include watches, and cancellation discards queued and late events", async () => {
  const { host, scheduler, calls, watch, run } = setup();
  scheduler.agentStarted();
  await watch({ trigger: "output", match: "fail" });
  const list = await run("list_scheduled_jobs", {});
  assert.match(
    JSON.stringify(list.content),
    /watch-ci · watch output matching .*fail.* · 30m left · gh pr checks/,
  );
  calls[0]!.update("fail\n");
  await run("cancel_scheduled_job", { name: ci.name });
  assert.equal(calls[0]?.signal?.aborted, true);
  assert.deepEqual(scheduler.list(), []);
  await watch();
  calls[0].finish("old command");
  await Promise.resolve();
  scheduler.agentSettled();
  mock.timers.tick(0);
  assert.deepEqual(host.sent, []);
  assert.equal(calls[1]?.signal?.aborted, false);
});

test("session shutdown aborts the command without saving or delivering the watch", async () => {
  const { host, scheduler, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("one\n");
  scheduler.dispose();
  assert.equal(calls[0]?.signal?.aborted, true);
  calls[0].update("one\ntwo\n");
  calls[0].finish("done");
  await Promise.resolve();
  mock.timers.tick(60 * MINUTE);
  assert.deepEqual(host.sent, []);
  assert.deepEqual(host.entries, []);
  assert.deepEqual(scheduler.list(), []);
});

test("rejects invalid watches or unavailable Bash without starting anything", async () => {
  const { host, calls, watch } = setup();
  await assert.rejects(watch({ name: "not valid" }), /lowercase/);
  await assert.rejects(watch({ prompt: " " }), /non-empty prompt/);
  await assert.rejects(watch({ command: " " }), /non-empty command/);
  await assert.rejects(watch({ match: "failed" }), /only with trigger/);
  await assert.rejects(watch({ trigger: "output", match: " " }), /non-empty match/);
  for (const timeout of ["never", "0s", "2h1s"]) {
    await assert.rejects(watch({ timeout }), /timeout from 1s to 2h/);
  }
  Object.assign(host.toolContext, { tools: [] });
  await assert.rejects(watch(), /require the Bash tool/);
  assert.deepEqual(calls, []);
  const headless = setup({ interactive: false });
  await assert.rejects(headless.watch(), /interactive/);
  assert.deepEqual(headless.calls, []);
});

test("watches share names and the pending job limit with timed jobs", async () => {
  const { scheduler, calls, watch } = setup();
  const timer = { name: "timer", prompt: "Later.", dueAt: Date.now() + MINUTE };
  scheduler.add(timer);
  await assert.rejects(watch({ name: timer.name }), /already named/);
  await watch();
  assert.throws(() => scheduler.add({ ...timer, name: ci.name }), /already named/);
  for (let i = 2; i < MAX_PENDING_JOBS; i++) scheduler.add({ ...timer, name: `timer-${i}` });
  await assert.rejects(watch({ name: "one-more" }), /pending jobs/);
  assert.equal(calls.length, 1);
});
