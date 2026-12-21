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

function aheadOfRemote(t: TestContext) {
  const fixture = checkout(t);
  const { git, cwd } = fixture;
  git("mv", "src/a #b", "src/new.ts");
  writeFileSync(join(cwd, "main"), "local\nsecond\n");
  git("add", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "local edits");
  return fixture;
}

test("rejects links to a file added only on the local branch", async (t) => {
  const { browse } = aheadOfRemote(t);

  await assert.rejects(browse("src/new.ts"), /not found.*origin\/main/i);
  await assert.rejects(browse("history src/new.ts"), /tracked file/i);
  await assert.rejects(browse("blame src/new.ts:1"), /tracked file/i);
});

test("the picker lists the remote tree even after a local rename", async (t) => {
  const { browse } = aheadOfRemote(t);

  const plan = await browse("pick", "src", (files) => {
    assert.deepEqual(files, ["a #b"]);
    return Promise.resolve(files[0]);
  });

  assert.equal(plan?.url, `${home}/blob/main/src/a%20%23b`);
});

test("a missing branch uses the remote default tree for files and blame", async (t) => {
  const { browse, git } = aheadOfRemote(t);
  git("checkout", "-b", "topic");

  await assert.rejects(browse("src/new.ts"), /not found.*origin\/main/i);
  const plan = await browse("blame src/a #b:1");

  assert.equal(plan?.url, `${home}/blame/main/src/a%20%23b#L1`);
  assert.match(plan?.warnings.join(" ") ?? "", /Using main/);
});

test("permalinks to unpushed files keep the local commit and warn", async (t) => {
  const { browse, git } = aheadOfRemote(t);

  const plan = await browse("--permalink src/new.ts:1");

  assert.equal(plan?.url, `${home}/blob/${git("rev-parse", "HEAD")}/src/new.ts#L1`);
  assert.match(plan?.warnings.join(" ") ?? "", /may not work/);
});

test("checks line bounds against the linked revision, including unterminated lines", async (t) => {
  const { browse } = aheadOfRemote(t);

  await assert.rejects(browse("main:2"), /only 1 line/i);
  await assert.rejects(browse("--ref HEAD~1 blame main:1-2"), /only 1 line/i);
  assert.match((await browse("main:1"))?.warnings.join(" ") ?? "", /working tree/i);
});

test("warns about unstaged changes for permalink line links without changing the range", async (t) => {
  const { browse, cwd } = checkout(t);
  writeFileSync(join(cwd, "src", "a #b"), "inserted\nfirst\nsecond\n");

  const plan = await browse("--permalink a #b:2", "src");

  assert.ok(plan?.url.endsWith("/src/a%20%23b#L2"));
  assert.match(plan?.warnings.join(" ") ?? "", /working tree/i);
  await assert.rejects(browse("src/a #b:3"), /only 2 lines/i);
});

test("rejects a line link into an empty file", async (t) => {
  const { browse, git, cwd } = checkout(t);
  writeFileSync(join(cwd, "main"), "");
  git("add", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "empty file");

  await assert.rejects(browse("--permalink main:1"), /only 0 lines/i);
});

test("does not mistake a local-only path for a tag of the same name", async (t) => {
  const { browse, git } = aheadOfRemote(t);
  git("tag", "src/new.ts");

  await assert.rejects(browse("src/new.ts"), /Use --permalink/);
});

test("warns when no local tracking data can verify a branch link", async (t) => {
  const { browse, git } = checkout(t);
  git("remote", "add", "other", "git@github.com:org/other.git");

  const plan = await browse("--remote other main");

  assert.match(plan?.warnings.join(" ") ?? "", /cannot verify/i);
});

test("Markdown links preserve the plain URL and escape label and destination delimiters", async (t) => {
  const { browse, git, cwd } = checkout(t);
  writeFileSync(join(cwd, "a[b](c).ts"), "first");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "file");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const plan = await browse("--markdown a[b](c).ts:1");
  assert.ok(plan && "clipboardText" in plan);
  assert.equal(plan.url, `${home}/blob/main/a%5Bb%5D(c).ts#L1`);
  assert.equal(plan.clipboardText, `[a\\[b\\](c).ts:1](${home}/blob/main/a%5Bb%5D%28c%29.ts#L1)`);
});
