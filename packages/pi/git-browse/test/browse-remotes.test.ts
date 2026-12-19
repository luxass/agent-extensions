import assert from "node:assert/strict";
import { test } from "node:test";

import { browseRemoteUrl } from "../src/browse-remotes.ts";

function remoteUrl(raw: string) {
  return browseRemoteUrl(raw, () => Promise.resolve(undefined));
}

test("remote conversion omits credentials, queries and SSH ports", async () => {
  for (const raw of [
    "https://user:pass@example.org/org/name.git?key=private",
    "ssh://git@example.org:2222/org/name.git",
    "git@example.org:org/name",
    "git+ssh://example.org/org/name.git",
    "git://example.org/org/name",
  ]) {
    assert.equal((await remoteUrl(raw))?.href, "https://example.org/org/name");
  }
  assert.equal(
    (await remoteUrl("git@ssh.dev.azure.com:v3/org/project/repo"))?.href,
    "https://dev.azure.com/org/project/_git/repo",
  );
  for (const raw of ["file:///tmp/repo", "/tmp/repo", "-F:org/name", "https://"])
    assert.equal(await remoteUrl(raw), undefined);
});
