import assert from "node:assert/strict";
import { test } from "node:test";

import { createBrowseRepository } from "../src/browse-repository.ts";

function repositoryWithExit(code: number, killed = false) {
  return createBrowseRepository(() => Promise.resolve({ code, killed, stdout: "" }));
}

test("only quiet reference lookups treat exit 1 as a missing ref", async () => {
  const repository = repositoryWithExit(1);
  assert.equal(await repository.resolveRevision("missing"), undefined);
  assert.equal(await repository.defaultBranch("origin"), undefined);
  await assert.rejects(repository.remoteUrls(), /Git query failed: git remote/u);
});

test("failed Git queries do not trigger a fallback to another branch", async () => {
  const repository = repositoryWithExit(128);
  await assert.rejects(repository.resolveRevision("HEAD"), /Git query failed: git rev-parse/u);
  await assert.rejects(repository.currentBranch(), /Git query failed: git symbolic-ref/u);
  await assert.rejects(repositoryWithExit(1, true).currentBranch(), /Git stopped/u);
});
