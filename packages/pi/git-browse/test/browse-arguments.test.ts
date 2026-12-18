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
    markdown: false,
    permalink: true,
  });
  for (const input of ["--unknown", "--copy -n", "file:0", ":10", "--permalink repo"]) {
    assert.throws(() => parseBrowseRequest(input));
  }
});

const defaults = { copy: false, markdown: false, permalink: false };

test("remote and revision selection work with the current tree and picker", () => {
  const options = { ...defaults, remote: "upstream", revision: "release/v1" };
  assert.deepEqual(parseBrowseRequest("--remote upstream --ref release/v1"), {
    ...options,
    kind: "current",
  });
  assert.deepEqual(parseBrowseRequest("--ref release/v1 --remote upstream pick"), {
    ...options,
    kind: "pick",
  });
});

test("Markdown implies copy and file commands preserve spaces and line ranges", () => {
  assert.deepEqual(parseBrowseRequest('--markdown --ref HEAD~2 blame "a b.ts":5-3'), {
    kind: "blame",
    value: "a b.ts",
    lines: { start: 3, end: 5 },
    revision: "HEAD~2",
    copy: true,
    markdown: true,
    permalink: false,
  });
  assert.deepEqual(parseBrowseRequest("history docs/my file.md"), {
    ...defaults,
    kind: "history",
    value: "docs/my file.md",
    lines: undefined,
  });
});

test("comparison endpoints and issue numbers are distinct from path requests", () => {
  assert.deepEqual(parseBrowseRequest("--remote fork compare main...topic/foo"), {
    ...defaults,
    remote: "fork",
    kind: "compare",
    base: "main",
    head: "topic/foo",
  });
  for (const kind of ["issue", "pr"]) {
    assert.deepEqual(parseBrowseRequest(`${kind} 42`), { ...defaults, kind, number: 42 });
  }
  for (const name of ["pick", "repo", "pr", "history", "issue", "compare", "blame"]) {
    assert.equal(parseBrowseRequest(`./${name}`).kind, "path-or-revision");
  }
});

test("reject missing arguments, invalid values and incompatible options", () => {
  for (const input of [
    '--remote ""',
    '--ref "-n"',
    "--ref bad\0ref",
    "--remote",
    "--ref",
    "--remote --copy",
    "--ref -n",
    "--remote -v repo",
    "pick file",
    "repo file",
    "blame",
    "history",
    "history file.ts:2",
    "blame file.ts:0",
    "issue",
    "issue 0",
    "pr -1",
    "pr 1.5",
    "pr 9007199254740992",
    "issue 1 extra",
    "compare",
    "compare a..b",
    "compare ...b",
    "compare a...",
    "compare a...b...c",
    "compare a....b",
    "compare -a...b",
    "compare a...-b",
    "compare a...b c",
  ]) {
    assert.throws(() => parseBrowseRequest(input), { name: "GitBrowseError" }, input);
  }
  for (const command of ["compare a...b", "issue 1", "pr 2", "repo"]) {
    for (const flag of ["--permalink", "--ref main"]) {
      assert.throws(() => parseBrowseRequest(`${flag} ${command}`), /Cannot use/u);
    }
  }
});

test("completion distinguishes command arguments from paths and preserves option values", () => {
  const files = ["src/main.ts", "src/lib/util.ts", "pick", "issue 2"];
  const complete = (input: string) => browseCompletions(input, files).map((item) => item.value);
  assert.deepEqual(complete("--markdown --remote fork co"), ["--markdown --remote fork compare"]);
  assert.deepEqual(complete("--ref v1 --copy blame src/m"), ["--ref v1 --copy blame src/main.ts"]);
  assert.deepEqual(complete("history src/l"), ["history src/lib/"]);
  assert.deepEqual(complete("./p"), ["./pick"]);
  assert.deepEqual(complete("./i"), ["./issue 2"]);
  for (const input of ["--ref ", "--remote or", "compare ", "pr ", "issue ", "--ref v1 co"]) {
    assert.deepEqual(complete(input), []);
  }
});

test("completion retains options and collapses sibling paths", () => {
  const files = ["src/lib/a", "src/lib/b", "src/main.ts"];
  assert.deepEqual(
    browseCompletions("--copy src/", files).map((item) => item.value),
    ["--copy src/lib/", "--copy src/main.ts"],
  );
});
