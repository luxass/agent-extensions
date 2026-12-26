import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { failureReason, logFailure } from "../src/failure-log.ts";
import { agentDir, compactionHost } from "./compaction-host.ts";
import { user } from "./session-entries.ts";

const directory = join(agentDir, "logs");
const path = join(directory, "background-compaction.log");
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => rmSync(directory, { recursive: true, force: true }));

it("failed snapshots explain retries and fallback without exposing provider text", async () => {
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  host.requests[0]!.reject(new Error("503 secret@example.invalid conversation text"));
  expect(await host.compact()).toBeUndefined();
  expect(host.turn()).toBeUndefined();
  expect(host.requests).toHaveLength(1);
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/1\/2.*provider unavailable.*new snapshot/);
  host.branch.push(user("c", "b"));
  expect(host.turn()).toBeUndefined();
  await host.reply("secret malformed response");
  await host.reply("secret again");
  expect(host.notices).toHaveLength(1);
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(
    /fallback .*\n.*2\/2.*invalid summary format.*leaving compaction to Pi/,
  );
  const log = readFileSync(path, "utf8");
  expect(log.trim().split("\n")).toHaveLength(2);
  expect(log).toMatch(/active attempt=1 tokens=8000 reason=provider unavailable/);
  expect(log).toMatch(/attempt=2 .*invalid summary format/);
  expect(log + host.notices.join(" ")).not.toMatch(/secret|conversation text/);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  await host.emit("session_start");
  await host.command.run();
  expect(host.notices.at(-1)!).not.toMatch(/failed|fallback/);
  expect(readFileSync(path, "utf8")).toBe(log);
});

it("cancelled work and expired prompts do not use a retry or write logs", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: 0 });
  const host = compactionHost({ cacheSeconds: 300 });
  expect(host.turn()).toBeUndefined();
  await host.emit("model_select");
  expect(host.requests[0]?.signal.aborted).toBeTruthy();
  await host.reply("## Goal\nObsolete response");
  expect(await host.compact()).toBeUndefined();
  expect(host.notices).toStrictEqual([]);
  await host.emit("context_with_system", { messages: [] });
  vi.advanceTimersByTime(300000);
  expect(host.turn()).toBeUndefined();
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/Skipped: prompt cache/);
  expect(existsSync(path)).toBe(false);
  await host.emit("context_with_system", { messages: [] });
  expect(host.turn()).toBeUndefined();
  const waiting = host.compact();
  vi.advanceTimersByTime(90000);
  host.requests.at(-1)!.reject(new Error("provider timed out"));
  expect(await waiting).toBeUndefined();
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/1\/2.*provider timeout/);
  expect(readFileSync(path, "utf8")).toMatch(
    /attempt=1.*provider timeout duration_ms=90000 wait_ms=90000/,
  );
});

it("a failed log write cannot prevent native fallback", async () => {
  writeFileSync(directory, "blocked");
  const host = compactionHost();
  expect(host.turn()).toBeUndefined();
  host.requests[0]!.reject(new Error("unrecognized message with private text"));
  expect(await host.compact()).toBeUndefined();
  await host.command.run();
  expect(host.notices.at(-1)!).toMatch(/unclassified summary error.*\nCould not write/);
  expect(host.notices.at(-1)!).not.toMatch(/private/);
  expect(readFileSync(directory, "utf8")).toBe("blocked");
});

it("rotation keeps only the previous log", () => {
  mkdirSync(directory);
  writeFileSync(path, "a".repeat(65536));
  writeFileSync(path + ".1", "old");
  expect(logFailure("provider timeout", 1, 213000, true, 60000, 0)).toBeTruthy();
  expect(statSync(path + ".1").size).toBe(65536);
  expect(readFileSync(path, "utf8")).toMatch(
    /idle attempt=1 tokens=213000 reason=provider timeout/,
  );
});

it("failure labels are fixed even for structured errors", () => {
  expect(failureReason(Object.assign(new Error("private"), { status: 429 }))).toBe("rate limited");
  expect(failureReason(new Error("401 private"))).toBe("authentication or permission denied");
  expect(failureReason(new Error("generation hit the token cap"))).toBe("summary hit output limit");
  expect(failureReason(new Error("fetch failed"))).toBe("connection failure");
  expect(failureReason("private")).toBe("unclassified summary error");
});
