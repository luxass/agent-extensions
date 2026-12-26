import { expect, it } from "vitest";

import { parseBrowseRequest } from "../src/browse-arguments.ts";
import { browseCompletions } from "../src/browse-completions.ts";

it("flags precede the target and quoted ranges normalize to ascending lines", () => {
  expect(parseBrowseRequest('--permalink --copy "src/my file.ts":42-7')).toStrictEqual({
    kind: "path-or-revision",
    value: "src/my file.ts",
    lines: { start: 7, end: 42 },
    copy: true,
    markdown: false,
    permalink: true,
  });
  for (const input of ["--unknown", "--copy -n", "file:0", ":10", "--permalink repo"]) {
    expect(() => parseBrowseRequest(input)).toThrow();
  }
});

const defaults = { copy: false, markdown: false, permalink: false };

it("remote and revision selection work with the current tree and picker", () => {
  const options = { ...defaults, remote: "upstream", revision: "release/v1" };
  expect(parseBrowseRequest("--remote upstream --ref release/v1")).toStrictEqual({
    ...options,
    kind: "current",
  });
  expect(parseBrowseRequest("--ref release/v1 --remote upstream pick")).toStrictEqual({
    ...options,
    kind: "pick",
  });
});

it("Markdown implies copy and file commands preserve spaces and line ranges", () => {
  expect(parseBrowseRequest('--markdown --ref HEAD~2 blame "a b.ts":5-3')).toStrictEqual({
    kind: "blame",
    value: "a b.ts",
    lines: { start: 3, end: 5 },
    revision: "HEAD~2",
    copy: true,
    markdown: true,
    permalink: false,
  });
  expect(parseBrowseRequest("history docs/my file.md")).toStrictEqual({
    ...defaults,
    kind: "history",
    value: "docs/my file.md",
    lines: undefined,
  });
});

it("comparison endpoints and issue numbers are distinct from path requests", () => {
  expect(parseBrowseRequest("--remote fork compare main...topic/foo")).toStrictEqual({
    ...defaults,
    remote: "fork",
    kind: "compare",
    base: "main",
    head: "topic/foo",
  });
  for (const kind of ["issue", "pr"]) {
    expect(parseBrowseRequest(`${kind} 42`)).toStrictEqual({ ...defaults, kind, number: 42 });
  }
  for (const name of ["pick", "repo", "pr", "history", "issue", "compare", "blame"]) {
    expect(parseBrowseRequest(`./${name}`).kind).toBe("path-or-revision");
  }
});

it("reject missing arguments, invalid values and incompatible options", () => {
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
    expect(() => parseBrowseRequest(input), input).toThrow(
      expect.objectContaining({ name: "GitBrowseError" }),
    );
  }
  for (const command of ["compare a...b", "issue 1", "pr 2", "repo"]) {
    for (const flag of ["--permalink", "--ref main"]) {
      expect(() => parseBrowseRequest(`${flag} ${command}`)).toThrow(/Cannot use/u);
    }
  }
});

it("completion distinguishes command arguments from paths and preserves option values", () => {
  const files = ["src/main.ts", "src/lib/util.ts", "pick", "issue 2"];
  const complete = (input: string) => browseCompletions(input, files).map((item) => item.value);
  expect(complete("--markdown --remote fork co")).toStrictEqual([
    "--markdown --remote fork compare",
  ]);
  expect(complete("--ref v1 --copy blame src/m")).toStrictEqual([
    "--ref v1 --copy blame src/main.ts",
  ]);
  expect(complete("history src/l")).toStrictEqual(["history src/lib/"]);
  expect(complete("./p")).toStrictEqual(["./pick"]);
  expect(complete("./i")).toStrictEqual(["./issue 2"]);
  for (const input of ["--ref ", "--remote or", "compare ", "pr ", "issue ", "--ref v1 co"]) {
    expect(complete(input)).toStrictEqual([]);
  }
});

it("completion retains options and collapses sibling paths", () => {
  const files = ["src/lib/a", "src/lib/b", "src/main.ts"];
  expect(browseCompletions("--copy src/", files).map((item) => item.value)).toStrictEqual([
    "--copy src/lib/",
    "--copy src/main.ts",
  ]);
});
