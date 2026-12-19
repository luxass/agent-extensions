import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { planGitBrowse } from "../src/git-browse.ts";

function checkout(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-git-browse-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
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
  function browse(
    input: string,
    dir = ".",
    chooseFile: (files: string[]) => Promise<string | undefined> = () => Promise.resolve(undefined),
  ) {
    return planGitBrowse(
      input,
      (command, args) => {
        if (command === "ssh") return Promise.resolve({ code: 0, stdout: "hostname github.com" });
        assert.equal(command, "git");
        const result = spawnSync(command, args, {
          cwd: join(cwd, dir),
          encoding: "utf8",
          env,
        });
        return Promise.resolve({ code: result.status ?? -1, stdout: result.stdout });
      },
      { chooseRemote: () => Promise.resolve(undefined), chooseFile },
    );
  }
  return { git, browse, cwd };
}

const home = "https://github.com/org/project";

test("resolve branch, paths, subdirectories, and commits from a real checkout", async (t) => {
  const { browse, git } = checkout(t);
  assert.equal((await browse(""))?.url, `${home}/tree/main`);
  assert.equal((await browse("repo"))?.url, home);
  assert.equal((await browse("main"))?.url, `${home}/blob/main/main`);
  assert.equal((await browse("src/"))?.url, `${home}/tree/main/src`);
  assert.equal((await browse("a #b:2", "src"))?.url, `${home}/blob/main/src/a%20%23b#L2`);
  assert.equal((await browse("HEAD"))?.url, `${home}/commit/${git("rev-parse", "HEAD")}`);
  await assert.rejects(browse("src:1"), /Only files/u);
  await assert.rejects(browse("../outside"), /relative path/u);
  await assert.rejects(browse("missing"), /valid Git revision/u);
});

test("permalinks stay on HEAD when a new branch has no remote ref", async (t) => {
  const { browse, git } = checkout(t);
  git("checkout", "-b", "topic/new");
  assert.equal((await browse(""))?.url, home);
  assert.equal((await browse("main"))?.url, `${home}/blob/main/main`);
  const sha = git("rev-parse", "HEAD");
  assert.deepEqual(await browse("--copy --permalink src/a #b:1-2"), {
    url: `${home}/blob/${sha}/src/a%20%23b#L1-L2`,
    copy: true,
    warnings: [],
  });
  git("checkout", "--detach");
  assert.equal((await browse(""))?.url, `${home}/tree/${sha}`);
});

test("remote selection respects cancellation and an explicit push remote", async (t) => {
  const { browse, git } = checkout(t);
  git("remote", "rename", "origin", "upstream");
  git("remote", "add", "fork", "git@work:me/project.git");
  assert.equal(await browse("repo"), undefined);
  git("config", "branch.main.pushRemote", "fork");
  assert.equal((await browse("repo"))?.url, "https://github.com/me/project");
});

test("explicit remotes override origin and never silently fall back", async (t) => {
  const { browse, git } = checkout(t);
  git("remote", "add", "upstream", "git@gitlab.com:team/project.git");
  assert.equal(
    (await browse("--remote upstream pr 17"))?.url,
    "https://gitlab.com/team/project/-/merge_requests/17",
  );
  assert.equal((await browse("issue 42"))?.url, `${home}/issues/42`);
  await assert.rejects(browse("--remote missing repo"), /Unknown Git remote/u);
});

test("browse an earlier tree without switching the working copy", async (t) => {
  const { browse, git, cwd } = checkout(t);
  const old = git("rev-parse", "HEAD");
  git("tag", "v1");
  git("rm", "main");
  writeFileSync(join(cwd, "new.md"), "new");
  git("add", "new.md");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "rename");
  const head = git("rev-parse", "HEAD");
  assert.equal((await browse("--ref v1 main"))?.url, `${home}/blob/${old}/main`);
  assert.equal((await browse("--ref HEAD~1 main"))?.url, `${home}/blob/${old}/main`);
  git("update-ref", "refs/remotes/origin/main", head);
  assert.equal((await browse("--ref HEAD~1 main"))?.url, `${home}/blob/${old}/main`);
  git("update-ref", "refs/remotes/origin/main", old);
  assert.equal((await browse("--ref main main"))?.url, `${home}/blob/main/main`);
  assert.equal((await browse("--ref main --permalink main"))?.url, `${home}/blob/${old}/main`);
  await assert.rejects(browse("--ref v1 new.md"), /Path not found/u);
  await assert.rejects(browse("--ref unknown"), /Unknown Git revision/u);
  const comparison = await browse("compare main...HEAD");
  assert.equal(comparison?.url, `${home}/compare/main...${head}`);
  assert.equal(comparison?.warnings.length, 1);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("status", "--porcelain"), "");
});

test("history and blame require files and honor revision and line options", async (t) => {
  const { browse, git } = checkout(t);
  const sha = git("rev-parse", "HEAD");
  assert.equal(
    (await browse("--ref HEAD history src/a #b"))?.url,
    `${home}/commits/${sha}/src/a%20%23b`,
  );
  assert.equal((await browse("blame src/a #b:2-1"))?.url, `${home}/blame/main/src/a%20%23b#L1-L2`);
  await assert.rejects(browse("blame src"), /Expected a tracked file/u);
});

test("file picker uses paths relative to the session and respects cancellation", async (t) => {
  const { browse } = checkout(t);
  assert.equal(await browse("pick"), undefined);
  const plan = await browse("--markdown pick", "src", (files) => {
    assert.deepEqual(files, ["a #b"]);
    return Promise.resolve(files[0]);
  });
  assert.equal(plan?.copy, true);
  assert.ok(plan && "clipboardText" in plan);
  assert.equal(plan.clipboardText, `[src/a #b](${home}/blob/main/src/a%20%23b)`);
});

test("Markdown links preserve the plain URL and escape label and destination delimiters", async (t) => {
  const { browse, git, cwd } = checkout(t);
  writeFileSync(join(cwd, "a[b](c).ts"), "first");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "file");
  const plan = await browse("--markdown a[b](c).ts:1");
  assert.ok(plan && "clipboardText" in plan);
  assert.equal(plan.url, `${home}/blob/main/a%5Bb%5D(c).ts#L1`);
  assert.equal(plan.clipboardText, `[a\\[b\\](c).ts:1](${home}/blob/main/a%5Bb%5D%28c%29.ts#L1)`);
});
