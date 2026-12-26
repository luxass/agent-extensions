import { expect, it } from "vitest";

import { createBrowseRepository } from "../src/browse-repository.ts";

function repositoryWithExit(code: number, killed = false) {
  return createBrowseRepository(() => Promise.resolve({ code, killed, stdout: "" }));
}

it("only quiet reference lookups treat exit 1 as a missing ref", async () => {
  const repository = repositoryWithExit(1);
  expect(await repository.resolveRevision("missing")).toBeUndefined();
  expect(await repository.defaultBranch("origin")).toBeUndefined();
  await expect(repository.remoteUrls()).rejects.toThrow(/Git query failed: git remote/u);
});

it("failed Git queries do not trigger a fallback to another branch", async () => {
  const repository = repositoryWithExit(128);
  await expect(repository.resolveRevision("HEAD")).rejects.toThrow(
    /Git query failed: git rev-parse/u,
  );
  await expect(repository.currentBranch()).rejects.toThrow(/Git query failed: git symbolic-ref/u);
  await expect(repositoryWithExit(1, true).currentBranch()).rejects.toThrow(/Git stopped/u);
});
