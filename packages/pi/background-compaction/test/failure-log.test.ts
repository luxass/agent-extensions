import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { failureReason, logFailure } from "../src/failure-log.ts";
import { agentDir, compactionHost, user } from "./compaction-host.ts";

const directory = join(agentDir, "logs");
const path = join(directory, "background-compaction.log");
beforeEach(() => rmSync(directory, { recursive: true, force: true }));

test("failed snapshots explain retries and fallback without exposing provider text", async () => {
  const host = compactionHost();
  host.nonBlockingTurn();
  host.requests[0]!.reject(new Error("503 secret@example.invalid conversation text"));
  assert.equal(await host.compact(), undefined);
  await host.status();
  assert.match(host.notices.at(-1)!, /1\/2.*provider unavailable.*new snapshot/);
  host.branch.push(user("c", "b"));
  host.nonBlockingTurn();
  await host.reply("secret malformed response");
  await host.reply("secret again");
  assert.equal(host.notices.length, 1);
  await host.status();
  assert.match(
    host.notices.at(-1)!,
    /fallback .*\n.*2\/2.*invalid summary format.*leaving compaction to Pi/,
  );
  const log = readFileSync(path, "utf8");
  assert.equal(log.trim().split("\n").length, 2);
  assert.match(log, /active attempt=1 tokens=8000 reason=provider unavailable/);
  assert.match(log, /attempt=2 .*invalid summary format/);
  assert.doesNotMatch(log + host.notices.join(" "), /secret|conversation text/);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  await host.emit("session_start");
  await host.status();
  assert.doesNotMatch(host.notices.at(-1)!, /failed|fallback/);
  assert.equal(readFileSync(path, "utf8"), log);
});

test("cancelled work and expired prompts do not use a retry or write logs", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const host = compactionHost({ cacheSeconds: 300 });
  host.nonBlockingTurn();
  await host.emit("model_select");
  await host.reply("late response");
  await host.emit("context_with_system", { messages: [] });
  t.mock.timers.tick(300000);
  host.nonBlockingTurn();
  await host.status();
  assert.match(host.notices.at(-1)!, /Skipped: prompt cache/);
  assert.equal(existsSync(path), false);
  await host.emit("context_with_system", { messages: [] });
  host.nonBlockingTurn();
  const waiting = host.compact();
  t.mock.timers.tick(150000);
  host.requests.at(-1)!.reject(new Error("provider timed out"));
  assert.equal(await waiting, undefined);
  await host.status();
  assert.match(host.notices.at(-1)!, /1\/2.*provider timeout/);
  assert.match(
    readFileSync(path, "utf8"),
    /attempt=1.*provider timeout duration_ms=150000 wait_ms=150000/,
  );
});

test("a failed log write cannot prevent native fallback", async () => {
  writeFileSync(directory, "blocked");
  const host = compactionHost();
  host.nonBlockingTurn();
  host.requests[0]!.reject(new Error("unrecognized message with private text"));
  assert.equal(await host.compact(), undefined);
  await host.status();
  assert.match(host.notices.at(-1)!, /unclassified summary error.*\nCould not write/);
  assert.doesNotMatch(host.notices.at(-1)!, /private/);
  assert.equal(readFileSync(directory, "utf8"), "blocked");
});

test("rotation keeps only the previous log", () => {
  mkdirSync(directory);
  writeFileSync(path, "a".repeat(65536));
  writeFileSync(path + ".1", "old");
  assert.ok(logFailure("provider timeout", 1, 213000, true, 60000, 0));
  assert.equal(statSync(path + ".1").size, 65536);
  assert.match(readFileSync(path, "utf8"), /idle attempt=1 tokens=213000 reason=provider timeout/);
});

test("failure labels are fixed even for structured errors", () => {
  assert.equal(failureReason(Object.assign(new Error("private"), { status: 429 })), "rate limited");
  assert.equal(failureReason(new Error("401 private")), "authentication or permission denied");
  assert.equal(
    failureReason(new Error("generation hit the token cap")),
    "summary hit output limit",
  );
  assert.equal(failureReason(new Error("fetch failed")), "connection failure");
  assert.equal(failureReason("private"), "unclassified summary error");
});
