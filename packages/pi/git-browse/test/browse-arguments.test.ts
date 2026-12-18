import assert from "node:assert/strict";
import { test } from "node:test";

import { parseBrowseRequest } from "../src/browse-arguments.ts";
import { browseCompletions } from "../src/browse-completions.ts";

test("flags precede the target and quoted ranges normalize to ascending lines", () => {
  assert.deepEqual(parseBrowseRequest('--permalink --copy "src/my file.ts":42-7'), {
    kind: "path-or-revision",
    value: "src/my file.ts",
    lines: { start: 7, end: 42 },
    copy: true,
    permalink: true,
  });
  for (const input of ["--unknown", "--copy -n", "file:0", ":10", "--permalink repo"]) {
    assert.throws(() => parseBrowseRequest(input));
  }
});

test("completion retains options and collapses sibling paths", () => {
  const files = ["src/lib/a", "src/lib/b", "src/main.ts"];
  assert.deepEqual(
    browseCompletions("--copy src/", files).map((item) => item.value),
    ["--copy src/lib/", "--copy src/main.ts"],
  );
});
