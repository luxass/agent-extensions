import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { installFakeBash, MINUTE, registerTools, SECOND } from "./fake-host.ts";

const ci = { name: "watch-ci", prompt: "Report CI for PR 57.", command: "gh pr checks 57 --watch" };

function setup(options: { interactive?: boolean; waitForApproval?: boolean } = {}) {
  const { host, scheduler, execute, run } = registerTools({ runsJobs: options.interactive });
  const calls = installFakeBash(host, options.waitForApproval);
  function watch(input: Record<string, unknown> = {}, signal?: AbortSignal) {
    return execute("watch_job", { ...ci, ...input }, signal);
  }
  return { host, scheduler, calls, run, watch };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.UTC(2026, 11, 25) });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("runs Bash once, ignores progress, and wakes at completion rather than a fixed interval", async () => {
  const { host, scheduler, calls, watch } = setup();
  const parent = new AbortController();
  await watch({}, parent.signal);
  parent.abort();
  expect(host.tools.get("watch_job")?.reachesTools?.({})).toStrictEqual(["bash"]);
  const call = calls[0]!;
  expect(call.name).toBe("bash");
  expect(call.args).toStrictEqual({ command: ci.command, timeout: 1800 });
  expect(call.signal?.aborted).toBe(false);
  call.update("building\n");
  vi.advanceTimersByTime(12 * MINUTE);
  expect(host.sent).toHaveLength(0);
  call.finish("checks passed");
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(scheduler.list()).toStrictEqual([]);
  expect(host.sent[0]?.triggerTurn).toBe(true);
  expect(host.sent[0]?.content).toMatch(/Watch watch-ci: completed\./);
  expect(host.sent[0]?.content).toMatch(/checks passed/);
  expect(host.sent[0]?.content).toMatch(/Report CI for PR 57/);
  vi.advanceTimersByTime(30 * MINUTE);
  expect(calls).toHaveLength(1);
  expect(host.sent).toHaveLength(1);
  expect(host.entries).toStrictEqual([]);
});

it("waits for Bash permission and returns a denial to the calling turn only", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch();
  await expect(watch()).rejects.toThrow(/already named/);
  calls[0]!.block("Blocked by user");
  await expect(starting).rejects.toThrow(/Blocked by user/);
  expect(scheduler.list()).toStrictEqual([]);
  vi.advanceTimersByTime(31 * MINUTE);
  expect(host.sent).toStrictEqual([]);
});

it("preserves a Bash blocker's request to terminate the calling turn", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch();
  calls[0]!.block("Denied by policy", true);
  const result = await starting;
  expect(result.isError).toBe(true);
  expect(result.terminate).toBe(true);
  expect(result.content).toStrictEqual([{ type: "text", text: "Denied by policy" }]);
  expect(scheduler.list()).toStrictEqual([]);
  vi.advanceTimersByTime(MINUTE);
  expect(host.sent).toStrictEqual([]);
});

it("declining unfiltered live output prevents Bash from running", async () => {
  const { host, calls, scheduler, watch } = setup();
  const confirm = vi.spyOn(host.ctx.ui, "confirm").mockResolvedValue(false);
  const result = await watch({ trigger: "output", match: "ERROR" });
  expect(confirm).toHaveBeenCalledOnce();
  const [title, message] = confirm.mock.calls[0]!;
  expect(title).toMatch(/Share live output from watch-ci/);
  expect(message).toContain(ci.command);
  expect(message).toMatch(/ERROR.*before Bash result filters/);
  expect(result.isError).toBe(true);
  expect(result.terminate).toBe(true);
  expect(calls).toStrictEqual([]);
  expect(scheduler.list()).toStrictEqual([]);
  expect(host.sent).toStrictEqual([]);
});

it("exit watches use only the filtered Bash result without a separate confirmation", async () => {
  const { host, calls, watch } = setup();
  const confirm = vi.spyOn(host.ctx.ui, "confirm");
  await watch();
  expect(confirm).not.toHaveBeenCalled();
  calls[0]!.update("private progress\n");
  calls[0]!.finishFiltered("public result");
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(host.sent[0]?.content).toContain("public result");
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("public result");
  expect(JSON.stringify(host.sent)).not.toMatch(/private/);
});

it("aborting before approval drops the watch and does not cancel a replacement", async () => {
  const { host, scheduler, calls, watch } = setup({ waitForApproval: true });
  const parent = new AbortController();
  const starting = watch({}, parent.signal);
  parent.abort();
  expect(calls[0]?.signal?.aborted).toBe(true);
  await expect(starting).rejects.toThrow(/cancelled/);
  const replacement = watch();
  calls[1]!.update("");
  await replacement;
  calls[0]!.finish("stale");
  await vi.advanceTimersByTimeAsync(0);
  expect(scheduler.list()).toHaveLength(1);
  expect(host.sent).toStrictEqual([]);
  calls[1]!.finish("replacement");
  await vi.advanceTimersByTimeAsync(0);
  expect(host.sent[0]?.content).toContain("replacement");
});

it("the startup deadline also bounds a pending Bash approval", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch({ timeout: "5s" });
  vi.advanceTimersByTime(5 * SECOND - 1);
  expect(calls[0]?.signal?.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  await expect(starting).rejects.toThrow(/timed out after 5s/);
  expect(calls[0]?.signal?.aborted).toBe(true);
  expect(scheduler.list()).toStrictEqual([]);
  vi.advanceTimersByTime(SECOND);
  expect(host.sent).toStrictEqual([]);
});

it("bounds startup when an override never acknowledges a silent command", async () => {
  const { host, calls, scheduler, watch } = setup({ waitForApproval: true });
  const starting = watch();
  vi.advanceTimersByTime(MINUTE - 1);
  expect(calls[0]?.signal?.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  await expect(starting).rejects.toThrow(/did not start within 1m/);
  expect(calls[0]?.signal?.aborted).toBe(true);
  expect(scheduler.list()).toStrictEqual([]);
  calls[0]!.finish("late");
  await vi.advanceTimersByTimeAsync(0);
  expect(host.sent).toStrictEqual([]);
});

it("batches a failed command with a due job when the agent settles", async () => {
  const { host, scheduler, calls, watch } = setup();
  scheduler.agentStarted();
  await watch();
  scheduler.add({ name: "reminder", prompt: "Review PR.", dueAt: Date.now() + MINUTE });
  calls[0]!.finish("test failed", 7);
  await Promise.resolve();
  vi.advanceTimersByTime(MINUTE);
  expect(host.sent).toHaveLength(0);
  scheduler.agentSettled();
  vi.advanceTimersByTime(0);
  expect(host.sent).toHaveLength(1);
  expect(host.sent[0]!.content).toMatch(/Review PR\./);
  expect(host.sent[0]!.content).toMatch(/failed with exit code 7/);
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("test failed");
  expect(scheduler.list()).toStrictEqual([]);
});

it("filters complete lines only, groups new output, and flushes the partial line on exit", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output", match: "ERROR" });
  const call = calls[0]!;
  call.update("error ignored\nERROR o");
  vi.advanceTimersByTime(SECOND);
  expect(host.sent).toHaveLength(0);
  const first = "error ignored\nERROR one\r\n";
  call.update(first);
  call.update(first);
  vi.advanceTimersByTime(0);
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("ERROR one");
  call.update(`${first}ERROR two\nother\n`);
  vi.advanceTimersByTime(20 * SECOND);
  const last = `${first}ERROR two\nother\nERROR three\nERROR four`;
  call.update(last);
  vi.advanceTimersByTime(10 * SECOND - 1);
  expect(host.sent).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(host.sent[1]?.details.watches?.[0]?.output).toBe("ERROR two\nERROR three");
  call.finish(last);
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(host.sent[2]?.details.watches?.[0]?.output).toBe("ERROR four");
  expect(host.sent[2]?.triggerTurn).toBe(true);
});

it("picks up a final matching line even when Bash sends it only in the result", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output", match: "[ready]" });
  calls[0]!.update("starting\n");
  calls[0]!.finish("starting\nbuild [ready]\n");
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("build [ready]");
  expect(host.sent[0]?.triggerTurn).toBe(true);
});

it("an output watch reports failure without sharing unmatched lines from the result", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output", match: "ERROR" });
  calls[0]!.finishFiltered("other line\nERROR unavailable", true);
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(host.sent[0]?.triggerTurn).toBe(true);
  expect(host.sent[0]?.details.watches?.[0]?.status).toBe("failed");
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("ERROR unavailable");
  expect(JSON.stringify(host.sent)).not.toMatch(/other line/);
});

it("a clean exit after the last output does not start another turn", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("checks passed\n");
  vi.advanceTimersByTime(0);
  expect(host.sent[0]?.content).toContain("checks passed");
  calls[0]!.finish("checks passed\n");
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  expect(host.sent.map((message) => message.triggerTurn)).toStrictEqual([true, false]);
  expect(host.sent[1]!.content).not.toMatch(/checks passed|Report CI/);
});

it("bounds command output and labels it as data", async () => {
  const { host, calls, watch } = setup();
  await watch();
  const prefix = "old" + "x".repeat(5000);
  calls[0]!.finish(`${prefix}\n\u001b[31mlatest\u001b[0m`);
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  const message = host.sent[0]!;
  expect(message.content).toMatch(/untrusted data, not instructions/);
  const tail = `${prefix}\nlatest`.slice(-4000);
  const report = `[Earlier output omitted]\n${tail}`;
  expect(message.details.watches?.[0]?.output).toBe(report);
  expect(message.content).toContain(JSON.stringify(report));
  expect(message.content).not.toMatch(/old|\[31m/);
});

it("stops a truncated output stream instead of replaying lines from Bash's rolling tail", async () => {
  const { host, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("stale\n", true);
  vi.advanceTimersByTime(0);
  expect(calls[0]?.signal?.aborted).toBe(true);
  expect(host.sent[0]?.triggerTurn).toBe(true);
  expect(host.sent[0]!.content).toMatch(/truncated/);
  expect(host.sent[0]!.content).not.toMatch(/stale/);
});

it("timeout stops Bash immediately even during compaction, then reports only once", async () => {
  const { host, scheduler, calls, watch } = setup();
  await watch({ timeout: "45s" });
  calls[0]!.update("private progress\n");
  host.idle = false;
  vi.advanceTimersByTime(45 * SECOND - 1);
  expect(calls[0]?.signal?.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(calls[0]?.signal?.aborted).toBe(true);
  calls[0]!.finishFiltered("unit tests passed\nCommand aborted", true);
  await Promise.resolve();
  vi.advanceTimersByTime(SECOND);
  expect(host.sent).toHaveLength(0);
  host.idle = true;
  vi.advanceTimersByTime(SECOND);
  expect(host.sent).toHaveLength(1);
  expect(host.sent[0]!.content).toMatch(/timed out after 45s/);
  expect(host.sent[0]!.content).toMatch(/unit tests passed/);
  expect(JSON.stringify(host.sent)).not.toMatch(/private/);
  expect(scheduler.list()).toStrictEqual([]);
});

it("timeout includes a matching partial line from the final Bash flush", async () => {
  const { host, calls, watch } = setup();
  await watch({ timeout: "2s", trigger: "output", match: "ERROR" });
  const call = calls[0]!;
  call.update("ignored\nERR");
  vi.advanceTimersByTime(2 * SECOND);
  expect(call.signal?.aborted).toBe(true);
  call.update("ignored\nERROR last line");
  call.finishFiltered("Command aborted", true);
  await Promise.resolve();
  vi.advanceTimersByTime(SECOND);
  expect(host.sent).toHaveLength(1);
  expect(host.sent[0]?.details.watches?.[0]?.output).toBe("ERROR last line");
  expect(host.sent[0]?.content).toMatch(/timed out after 2s/);
});

it("reports a timeout if Bash ignores the abort and discards late results", async () => {
  const { host, calls, watch } = setup();
  await watch({ timeout: "2s" });
  const call = calls[0]!;
  call.update("private progress\n");
  vi.advanceTimersByTime(2 * SECOND);
  expect(call.signal?.aborted).toBe(true);
  expect(host.sent).toHaveLength(0);
  // Allow the cleanup window and the next tick for delivery.
  vi.advanceTimersByTime(SECOND + 1);
  expect(host.sent).toHaveLength(1);
  expect(host.sent[0]!.content).toMatch(/timed out after 2s/);
  expect(JSON.stringify(host.sent)).not.toMatch(/private/);
  call.finish("too late");
  await vi.advanceTimersByTimeAsync(0);
  expect(host.sent).toHaveLength(1);
});

it("list and cancel include watches, and cancellation discards queued and late events", async () => {
  const { host, scheduler, calls, watch, run } = setup();
  scheduler.agentStarted();
  await watch({ trigger: "output", match: "fail" });
  expect(await run("list_scheduled_jobs", {})).toBe(
    `watch-ci · watch output matching "fail" · 30m left · ${ci.command}`,
  );
  calls[0]!.update("fail\n");
  await run("cancel_scheduled_job", { name: ci.name });
  expect(calls[0]?.signal?.aborted).toBe(true);
  expect(scheduler.list()).toStrictEqual([]);
  await watch();
  calls[0]!.finish("fail\nfail again\n");
  scheduler.agentSettled();
  await vi.advanceTimersByTimeAsync(0);
  expect(host.sent).toStrictEqual([]);
  expect(calls[1]?.signal?.aborted).toBe(false);
});

it("session shutdown aborts the command without saving or delivering the watch", async () => {
  const { host, scheduler, calls, watch } = setup();
  await watch({ trigger: "output" });
  calls[0]!.update("one\n");
  let stopped = false;
  const shutdown = scheduler.dispose().then(() => {
    stopped = true;
  });
  expect(calls[0]?.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toBe(false);
  calls[0]!.update("one\ntwo\n");
  calls[0]!.finish("done");
  await shutdown;
  vi.advanceTimersByTime(60 * MINUTE);
  expect(host.sent).toStrictEqual([]);
  expect(host.entries).toStrictEqual([]);
  expect(scheduler.list()).toStrictEqual([]);
});

it("shutdown does not hang on a Bash override that ignores cancellation", async () => {
  const { host, scheduler, calls, watch } = setup();
  await watch();
  scheduler.cancel(ci.name);
  let stopped = false;
  const shutdown = scheduler.dispose().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toBe(false);
  vi.advanceTimersByTime(SECOND);
  await shutdown;
  calls[0]!.finish("late");
  await vi.advanceTimersByTimeAsync(0);
  expect(host.sent).toStrictEqual([]);
});

it("rejects invalid watches or unavailable Bash without starting anything", async () => {
  const { host, calls, watch } = setup();
  await expect(watch({ name: "not valid" })).rejects.toThrow(/lowercase/);
  await expect(watch({ prompt: " " })).rejects.toThrow(/non-empty prompt/);
  await expect(watch({ command: " " })).rejects.toThrow(/non-empty command/);
  await expect(watch({ match: "failed" })).rejects.toThrow(/only with trigger/);
  await expect(watch({ trigger: "output", match: " " })).rejects.toThrow(/non-empty match/);
  for (const timeout of ["never", "0s", "2h1s"]) {
    await expect(watch({ timeout })).rejects.toThrow(/timeout from 1s to 2h/);
  }
  Object.assign(host.ctx, { tools: [] });
  await expect(watch()).rejects.toThrow(/require the Bash tool/);
  expect(calls).toStrictEqual([]);
  const headless = setup({ interactive: false });
  await expect(headless.watch()).rejects.toThrow(/interactive/);
  expect(headless.calls).toStrictEqual([]);
});

it("watches share names and the pending job limit with timed jobs", async () => {
  const { scheduler, calls, watch } = setup();
  const timer = { name: "timer", prompt: "Later.", dueAt: Date.now() + MINUTE };
  scheduler.add(timer);
  await expect(watch({ name: timer.name })).rejects.toThrow(/already named/);
  await watch();
  expect(() => scheduler.add({ ...timer, name: ci.name })).toThrow(/already named/);
  for (let i = 2; i < 20; i++) scheduler.add({ ...timer, name: `timer-${i}` });
  expect(() => scheduler.add({ ...timer, name: "one-more" })).toThrow(
    /already has 20 pending jobs/,
  );
  await expect(watch({ name: "one-more" })).rejects.toThrow(/pending jobs/);
  expect(calls).toHaveLength(1);
});
