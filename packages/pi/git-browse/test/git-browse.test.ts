import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi, type TestContext } from "vitest";

import { planGitBrowse } from "../src/git-browse.ts";

function checkout(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-browse-"));
  t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  function git(...args: string[]) {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env,
    }).replace(/\n$/u, "");
  }
  git("init", "-b", "main");
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "a #b"), "first\nsecond\n");
  writeFileSync(join(cwd, "main"), "path wins");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "initial");
  git("remote", "add", "origin", "git@github.com:org/project.git");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const chooseRemote = vi.fn(async (_names: string[]) => undefined);
  function browse(
    input: string,
    dir = ".",
    chooseFile: (files: string[]) => Promise<string | undefined> = () => Promise.resolve(undefined),
  ) {
    return planGitBrowse(
      input,
      (command, args) => {
        if (command === "ssh") return Promise.resolve({ code: 0, stdout: "hostname github.com" });
        expect(command).toBe("git");
        const result = spawnSync(command, args, {
          cwd: join(cwd, dir),
          encoding: "utf8",
          env,
        });
        return Promise.resolve({ code: result.status ?? -1, stdout: result.stdout });
      },
      { chooseRemote, chooseFile },
    );
  }
  return { git, browse, cwd, chooseRemote };
}

const home = "https://github.com/org/project";

it("resolve branch, paths, subdirectories, and commits from a real checkout", async (t) => {
  const { browse, git } = checkout(t);
  expect((await browse(""))?.url).toBe(`${home}/tree/main`);
  expect((await browse("repo"))?.url).toBe(home);
  expect((await browse("main"))?.url).toBe(`${home}/blob/main/main`);
  expect((await browse("src/"))?.url).toBe(`${home}/tree/main/src`);
  expect((await browse("a #b:2", "src"))?.url).toBe(`${home}/blob/main/src/a%20%23b#L2`);
  expect((await browse("HEAD"))?.url).toBe(`${home}/commit/${git("rev-parse", "HEAD")}`);
  await expect(browse("src:1")).rejects.toThrow(/Only files/u);
  await expect(browse("../outside")).rejects.toThrow(/relative path/u);
  await expect(browse("missing")).rejects.toThrow(/valid Git revision/u);
});

it("permalinks stay on HEAD when a new branch has no remote ref", async (t) => {
  const { browse, git } = aheadOfRemote(t);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-b", "topic/new", "HEAD~1");
  expect((await browse(""))?.url).toBe(home);
  expect((await browse("main"))?.url).toBe(`${home}/blob/main/main`);
  const sha = git("rev-parse", "HEAD");
  expect(await browse("--copy --permalink src/a #b:1-2")).toStrictEqual({
    url: `${home}/blob/${sha}/src/a%20%23b#L1-L2`,
    copy: true,
    warnings: [],
  });
  git("checkout", "--detach");
  expect((await browse(""))?.url).toBe(`${home}/tree/${sha}`);
});

it("remote selection respects cancellation and an explicit push remote", async (t) => {
  const { browse, git, chooseRemote } = checkout(t);
  git("remote", "rename", "origin", "upstream");
  git("remote", "add", "fork", "git@work:me/project.git");
  expect(await browse("repo")).toBeUndefined();
  expect(chooseRemote).toHaveBeenCalledExactlyOnceWith(
    expect.arrayContaining(["fork", "upstream"]),
  );
  git("config", "branch.main.pushRemote", "fork");
  expect((await browse("repo"))?.url).toBe("https://github.com/me/project");
});

it("explicit remotes override origin and never silently fall back", async (t) => {
  const { browse, git } = checkout(t);
  git("remote", "add", "upstream", "git@gitlab.com:team/project.git");
  expect((await browse("--remote upstream pr 17"))?.url).toBe(
    "https://gitlab.com/team/project/-/merge_requests/17",
  );
  expect((await browse("issue 42"))?.url).toBe(`${home}/issues/42`);
  await expect(browse("--remote missing repo")).rejects.toThrow(/Unknown Git remote/u);
});

it("browse an earlier tree without switching the working copy", async (t) => {
  const { browse, git, cwd } = checkout(t);
  const old = git("rev-parse", "HEAD");
  git("tag", "v1");
  git("rm", "main");
  writeFileSync(join(cwd, "new.md"), "new");
  git("add", "new.md");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "rename");
  const head = git("rev-parse", "HEAD");
  expect((await browse("--ref v1 main"))?.url).toBe(`${home}/blob/${old}/main`);
  expect((await browse("--ref HEAD~1 main"))?.url).toBe(`${home}/blob/${old}/main`);
  git("update-ref", "refs/remotes/origin/main", head);
  expect((await browse("--ref HEAD~1 main"))?.url).toBe(`${home}/blob/${old}/main`);
  git("update-ref", "refs/remotes/origin/main", old);
  expect((await browse("--ref main main"))?.url).toBe(`${home}/blob/main/main`);
  expect((await browse("--ref main --permalink main"))?.url).toBe(`${home}/blob/${old}/main`);
  await expect(browse("--ref v1 new.md")).rejects.toThrow(/Path not found/u);
  await expect(browse("--ref unknown")).rejects.toThrow(/Unknown Git revision/u);
  const comparison = await browse("compare main...HEAD");
  expect(comparison?.url).toBe(`${home}/compare/main...${head}`);
  expect(comparison?.warnings).toStrictEqual([expect.stringMatching(/may not work/)]);
  expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("status", "--porcelain")).toBe("");
});

it("history and blame require files and honor revision and line options", async (t) => {
  const { browse, git } = checkout(t);
  const sha = git("rev-parse", "HEAD");
  expect((await browse("--ref HEAD history src/a #b"))?.url).toBe(
    `${home}/commits/${sha}/src/a%20%23b`,
  );
  expect((await browse("blame src/a #b:2-1"))?.url).toBe(`${home}/blame/main/src/a%20%23b#L1-L2`);
  await expect(browse("blame src")).rejects.toThrow(/Expected a tracked file/u);
});

it("file picker uses session-relative remote paths after a local rename and respects cancellation", async (t) => {
  const { browse } = aheadOfRemote(t);
  expect(await browse("pick")).toBeUndefined();
  const plan = await browse("--markdown pick", "src", (files) => {
    expect(files).toStrictEqual(["a #b"]);
    return Promise.resolve(files[0]);
  });
  expect(plan?.url).toBe(`${home}/blob/main/src/a%20%23b`);
  expect(plan?.copy).toBe(true);
  if (!(plan && "clipboardText" in plan)) expect.fail("Expected a clipboard plan");
  expect(plan.clipboardText).toBe(`[src/a #b](${home}/blob/main/src/a%20%23b)`);
});

function aheadOfRemote(t: TestContext) {
  const fixture = checkout(t);
  const { git, cwd } = fixture;
  git("mv", "src/a #b", "src/new.ts");
  writeFileSync(join(cwd, "main"), "local\nsecond\n");
  git("add", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "local edits");
  return fixture;
}

it("rejects links to a file added only on the local branch", async (t) => {
  const { browse } = aheadOfRemote(t);

  await expect(browse("src/new.ts")).rejects.toThrow(/not found.*origin\/main/i);
  await expect(browse("history src/new.ts")).rejects.toThrow(/tracked file/i);
  await expect(browse("blame src/new.ts:1")).rejects.toThrow(/tracked file/i);
});

it("a missing branch uses the remote default tree for files and blame", async (t) => {
  const { browse, git } = aheadOfRemote(t);
  git("checkout", "-b", "topic");

  await expect(browse("src/new.ts")).rejects.toThrow(/not found.*origin\/main/i);
  const plan = await browse("blame src/a #b:1");

  expect(plan?.url).toBe(`${home}/blame/main/src/a%20%23b#L1`);
  expect(plan?.warnings.join(" ") ?? "").toMatch(/Using main/);
});

it("permalinks to unpushed files keep the local commit and warn", async (t) => {
  const { browse, git } = aheadOfRemote(t);

  const plan = await browse("--permalink src/new.ts:1");

  expect(plan?.url).toBe(`${home}/blob/${git("rev-parse", "HEAD")}/src/new.ts#L1`);
  expect(plan?.warnings.join(" ") ?? "").toMatch(/may not work/);
});

it("checks line bounds against the linked revision, including unterminated lines", async (t) => {
  const { browse } = aheadOfRemote(t);

  await expect(browse("main:2")).rejects.toThrow(/only 1 line/i);
  await expect(browse("--ref HEAD~1 blame main:1-2")).rejects.toThrow(/only 1 line/i);
  expect((await browse("main:1"))?.warnings.join(" ") ?? "").toMatch(/working tree/i);
});

it("warns about unstaged changes for permalink line links without changing the range", async (t) => {
  const { browse, cwd, git } = checkout(t);
  writeFileSync(join(cwd, "src", "a #b"), "inserted\nfirst\nsecond\n");

  const plan = await browse("--permalink a #b:2", "src");

  expect(plan?.url).toBe(`${home}/blob/${git("rev-parse", "HEAD")}/src/a%20%23b#L2`);
  expect(plan?.warnings.join(" ") ?? "").toMatch(/working tree/i);
  await expect(browse("src/a #b:3")).rejects.toThrow(/only 2 lines/i);
});

it("rejects a line link into an empty file", async (t) => {
  const { browse, git, cwd } = checkout(t);
  writeFileSync(join(cwd, "main"), "");
  git("add", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "empty file");

  await expect(browse("--permalink main:1")).rejects.toThrow(/only 0 lines/i);
});

it("does not mistake a local-only path for a tag of the same name", async (t) => {
  const { browse, git } = aheadOfRemote(t);
  git("tag", "src/new.ts");

  await expect(browse("src/new.ts")).rejects.toThrow(/Use --permalink/);
});

it("warns when no local tracking data can verify a branch link", async (t) => {
  const { browse, git } = checkout(t);
  git("remote", "add", "other", "git@github.com:org/other.git");

  const plan = await browse("--remote other main");

  expect(plan?.url).toBe("https://github.com/org/other/blob/HEAD/main");
  expect(plan?.warnings.join(" ") ?? "").toMatch(/cannot verify/i);
});

it("Markdown links preserve the plain URL and escape label and destination delimiters", async (t) => {
  const { browse, git, cwd } = checkout(t);
  writeFileSync(join(cwd, "a[b](c).ts"), "first");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "file");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const plan = await browse("--markdown a[b](c).ts:1");
  if (!(plan && "clipboardText" in plan)) expect.fail("Expected a clipboard plan");
  expect(plan.url).toBe(`${home}/blob/main/a%5Bb%5D(c).ts#L1`);
  expect(plan.clipboardText).toBe(`[a\\[b\\](c).ts:1](${home}/blob/main/a%5Bb%5D%28c%29.ts#L1)`);
});
