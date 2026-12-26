import { expect, it } from "vitest";

import { browseRemoteUrl } from "../src/browse-remotes.ts";

function remoteUrl(raw: string) {
  return browseRemoteUrl(raw, () => Promise.resolve(undefined));
}

it("remote conversion omits credentials, queries and SSH ports", async () => {
  for (const raw of [
    "https://user:pass@example.org/org/name.git?key=private",
    "ssh://git@example.org:2222/org/name.git",
    "git@example.org:org/name",
    "git+ssh://example.org/org/name.git",
    "git://example.org/org/name",
  ]) {
    expect((await remoteUrl(raw))?.href).toBe("https://example.org/org/name");
  }
  expect((await remoteUrl("git@ssh.dev.azure.com:v3/org/project/repo"))?.href).toBe(
    "https://dev.azure.com/org/project/_git/repo",
  );
  for (const raw of ["file:///tmp/repo", "/tmp/repo", "-F:org/name", "https://"])
    expect(await remoteUrl(raw)).toBeUndefined();
});
