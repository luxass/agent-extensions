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
  function browse(input: string, dir = ".") {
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
      () => Promise.resolve(undefined),
    );
  }
  return { git, browse };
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
