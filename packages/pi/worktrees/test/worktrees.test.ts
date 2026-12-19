import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { getKeybindings, type TUI } from "@earendil-works/pi-tui";

import {
  GitWorktrees,
  parseWorktreeChanges,
  worktreeDirectoryName,
  type PiExec,
} from "../src/git-worktrees.ts";
import piWorktreesExtension from "../src/index.ts";

const execFileAsync = promisify(execFile);

function overlayInput(keys: () => string[]): ExtensionUIContext["custom"] {
  return (factory, options) =>
    new Promise((resolve, reject) => {
      assert.equal(options?.overlay, true);
      const tui = { requestRender() {} } as TUI;
      let finished = false;
      const overlay = factory(
        tui,
        {} as Theme,
        getKeybindings() as Parameters<typeof factory>[2],
        (value) => {
          finished = true;
          resolve(value);
        },
      );
      Promise.resolve(overlay)
        .then((component) => {
          for (const key of keys()) component.handleInput?.(key);
          assert.ok(finished, "The overlay did not finish");
        })
        .catch(reject);
    });
}

async function worktreeFixture(t: TestContext) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-worktrees-")));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: temp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Worktree Test",
    GIT_COMMITTER_NAME: "Worktree Test",
    GIT_AUTHOR_EMAIL: "worktrees@example.invalid",
    GIT_COMMITTER_EMAIL: "worktrees@example.invalid",
  };
  const exec: PiExec = async (command, args, options) => {
    try {
      const result = await execFileAsync(command, args, { cwd: options?.cwd, env });
      return { ...result, code: 0, killed: false, truncated: false };
    } catch (error) {
      const failure = error as { code?: number; stdout: string; stderr: string };
      if (typeof failure.code !== "number") throw error;
      return {
        code: failure.code,
        stdout: failure.stdout,
        stderr: failure.stderr,
        killed: false,
        truncated: false,
      };
    }
  };
  const run = async (cwd: string, ...args: string[]) => {
    const result = await exec("git", args, { cwd });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const repo = join(temp, "my repo");
  await run(temp, "init", "-b", "main", repo);
  await writeFile(join(repo, ".gitignore"), "*.ignored\n");
  await run(repo, "add", ".gitignore");
  await run(repo, "commit", "-m", "Initial commit");
  return { temp, repo, exec, run, worktrees: new GitWorktrees(exec, repo, "", "") };
}

test("creation uses the sibling layout and default base, including from a linked checkout", async (t) => {
  const { repo, worktrees, run, exec } = await worktreeFixture(t);
  const main = await run(repo, "rev-parse", "HEAD");
  await run(repo, "switch", "-c", "not-the-default");
  await run(repo, "commit", "--allow-empty", "-m", "Local commit");
  const branch = "feature/foo+bar";
  const plan = await worktrees.planWorktreeCreation({
    branch,
    directory: worktreeDirectoryName(branch),
    base: "",
  });
  assert.equal(plan.path, join(`${repo}.worktrees`, "feature-foo-bar"));
  await worktrees.createWorktree(plan);
  assert.equal(await run(plan.path, "symbolic-ref", "--short", "HEAD"), branch);
  assert.equal(await run(plan.path, "rev-parse", "HEAD"), main);

  const linked = new GitWorktrees(exec, plan.path, "", "");
  const explicit = await linked.planWorktreeCreation({
    branch: "review",
    directory: "review name",
    base: "not-the-default",
  });
  assert.equal(explicit.path, join(`${repo}.worktrees`, "review name"));
  await linked.createWorktree(explicit);
  assert.equal(
    await run(explicit.path, "rev-parse", "HEAD"),
    await run(repo, "rev-parse", "not-the-default"),
  );
  assert.equal(await run(repo, "symbolic-ref", "--short", "HEAD"), "not-the-default");
});

test("creation reuses an existing local branch and handles .bare and WT_DIR layouts", async (t) => {
  const { temp, repo, run, exec } = await worktreeFixture(t);
  const root = join(temp, "canonical");
  await mkdir(root);
  await run(repo, "clone", "--bare", repo, join(root, ".bare"));
  await writeFile(join(root, ".git"), "gitdir: ./.bare\n");
  const bare = new GitWorktrees(exec, root, "", "");
  assert.deepEqual(await bare.listWorktrees(), []);
  await run(root, "branch", "existing");
  const plan = await bare.planWorktreeCreation({
    branch: "existing",
    directory: "existing",
    base: "unused-base",
  });
  assert.equal(plan.kind, "existing");
  assert.equal(plan.path, join(root, "existing"));
  await bare.createWorktree(plan);
  assert.equal(await run(plan.path, "symbolic-ref", "--short", "HEAD"), "existing");
  assert.deepEqual(
    (await bare.listWorktrees()).map((tree) => [tree.path, tree.primary]),
    [[plan.path, false]],
  );

  const override = new GitWorktrees(exec, plan.path, "../custom worktrees", "");
  assert.equal(
    (await override.planWorktreeCreation({ branch: "next", directory: "next", base: "" })).path,
    join(root, "custom worktrees", "next"),
  );
});

test("creation rejects invalid input and never reuses an occupied destination", async (t) => {
  const { temp, repo, worktrees } = await worktreeFixture(t);
  await assert.rejects(
    () => worktrees.planWorktreeCreation({ branch: "--force", directory: "topic", base: "" }),
    /Invalid worktree branch/,
  );
  await assert.rejects(
    () => worktrees.planWorktreeCreation({ branch: "topic", directory: "../outside", base: "" }),
    /Invalid worktree directory/,
  );
  await assert.rejects(
    () => worktrees.planWorktreeCreation({ branch: "topic", directory: "topic", base: "--all" }),
    /does not resolve to a commit/,
  );
  const plan = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  await mkdir(`${repo}.worktrees`);
  await symlink(join(temp, "missing"), plan.path);
  await assert.rejects(() => worktrees.createWorktree(plan), /destination already exists/);
});

test("fetch updates and prunes origin and creation prefers the local counterpart of origin HEAD", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  await assert.rejects(() => worktrees.fetchOriginRefs(), /has no origin remote/);
  const remote = join(temp, "origin.git");
  await run(repo, "clone", "--bare", repo, remote);
  await run(remote, "branch", "trunk");
  await run(remote, "branch", "obsolete");
  await run(repo, "remote", "add", "origin", remote);
  await worktrees.fetchOriginRefs();
  assert.ok(await run(repo, "rev-parse", "refs/remotes/origin/obsolete"));
  await run(remote, "branch", "-d", "obsolete");
  await worktrees.fetchOriginRefs();
  assert.equal(await run(repo, "for-each-ref", "refs/remotes/origin/obsolete"), "");
  await run(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  const remoteBase = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  assert.equal(remoteBase.kind === "new" && remoteBase.base, "refs/remotes/origin/trunk");
  await run(repo, "branch", "trunk");
  const localBase = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  assert.equal(localBase.kind === "new" && localBase.base, "refs/heads/trunk");
});

test("count status records once, including renames, conflicts and unusual paths", () => {
  assert.deepEqual(
    parseWorktreeChanges("MM both\0R  new\0?? old\0?? a\nb\0!! build/\0UU merge\0"),
    {
      total: 5,
      staged: 2,
      modified: 2,
      untracked: 1,
      ignored: 1,
    },
  );
  for (const invalid of ["?? partial", "R  missing-source\0", "XX unknown\0"]) {
    assert.equal(parseWorktreeChanges(invalid), undefined);
  }
});

test("show inventory first, bound status checks and discard cancelled results", async (t) => {
  const { repo, exec } = await worktreeFixture(t);
  let checks = 0;
  let updates = 0;
  const controller = new AbortController();
  const git = new GitWorktrees(async (command, args, options) => {
    if (args[0] === "status") {
      checks++;
      if (checks === 3) controller.abort();
      else
        await new Promise<void>((resolve) =>
          controller.signal.addEventListener("abort", () => resolve()),
        );
    }
    return exec(command, args, options);
  }, repo);
  const [tree] = await git.listWorktrees();
  assert.ok(tree);
  assert.equal(tree.status, "loading");
  assert.equal(checks, 0);
  assert.ok(git.worktreeRemovalBlocker({ ...tree, primary: false, current: false }));
  await git.loadWorktreeStatuses([tree, tree, tree, tree], controller.signal, () => {
    updates++;
  });
  assert.equal(checks, 3);
  assert.equal(updates, 0);
});

test("a truncated status cannot authorize removal", async (t) => {
  const { repo, exec, run } = await worktreeFixture(t);
  await run(repo, "worktree", "add", "-b", "partial", "../partial");
  const git = new GitWorktrees(async (command, args, options) => {
    const result = await exec(command, args, options);
    return args[0] === "status" ? { ...result, truncated: true } : result;
  }, repo);
  const [, target] = await git.listWorktrees();
  assert.ok(target);
  await assert.rejects(
    () => git.removeWorktree(target, { deleteBranch: false }),
    /status is unavailable/,
  );
});

test("removal protects the current, primary, locked, missing, changed, and ignored-file checkouts", async (t) => {
  const { temp, repo, run, exec, worktrees } = await worktreeFixture(t);
  const plan = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  await worktrees.createWorktree(plan);
  const subdir = join(plan.path, "subdir");
  await mkdir(subdir);
  const alias = join(temp, "alias");
  await symlink(subdir, alias);
  const fromTopic = new GitWorktrees(exec, alias, "", "");
  const [primary, current] = await fromTopic.listWorktrees();
  assert.ok(primary && current);
  await assert.rejects(
    () => fromTopic.removeWorktree(current, { deleteBranch: true }),
    /current Pi worktree/,
  );
  await assert.rejects(
    () => fromTopic.removeWorktree(primary, { deleteBranch: true }),
    /primary checkout/,
  );

  const [, clean] = await worktrees.listWorktrees();
  assert.ok(clean);
  await run(repo, "worktree", "lock", "--reason", "release testing", plan.path);
  assert.equal((await worktrees.listWorktrees())[1]?.lockReason, "release testing");
  await assert.rejects(
    () => worktrees.removeWorktree(clean, { deleteBranch: true }),
    /locked worktree/,
  );
  await run(repo, "worktree", "unlock", plan.path);
  for (const filename of ["untracked", "build.ignored", ".gitignore"]) {
    const path = join(plan.path, filename);
    await writeFile(path, "user files");
    await assert.rejects(
      () => worktrees.removeWorktree(clean, { deleteBranch: true }),
      /changed, untracked, or ignored files/,
    );
    if (filename === ".gitignore") await run(plan.path, "restore", filename);
    else await rm(path);
  }
  await rm(plan.path, { recursive: true });
  const [, missing] = await worktrees.listWorktrees();
  assert.ok(missing);
  assert.equal(missing.prunable, true);
  assert.ok(missing.pruneReason);
  await assert.rejects(
    () => worktrees.removeWorktree(missing, { deleteBranch: true }),
    /status is unavailable/,
  );
});

test("removal uses the exact path and Git keeps an unmerged branch", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  const first = join(temp, "first", "same\nname");
  const second = join(temp, "second", "same\nname");
  await run(repo, "worktree", "add", "-b", "first", first);
  await run(repo, "worktree", "add", "-b", "second", second);
  const target = async (path: string) => {
    const entry = (await worktrees.listWorktrees()).find((entry) => entry.path === path);
    assert.ok(entry);
    return entry;
  };
  const oldSecond = await target(second);
  await run(second, "commit", "--allow-empty", "-m", "Unmerged commit");
  await assert.rejects(
    () => worktrees.removeWorktree(oldSecond, { deleteBranch: true }),
    /changed since selection/,
  );
  assert.match(
    (await worktrees.removeWorktree(await target(second), { deleteBranch: true })) ?? "",
    /Kept local branch after worktree removal: second/,
  );
  assert.equal(await run(repo, "branch", "--list", "second"), "second");
  await worktrees.removeWorktree(await target(first), { deleteBranch: true });
  assert.equal(await run(repo, "branch", "--list", "first"), "");
});

test("removal preserves detached commits until a branch or tag contains them", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  const path = join(temp, "detached");
  await run(repo, "worktree", "add", "--detach", path, "main");
  await run(path, "commit", "--allow-empty", "-m", "Detached commit");
  const [, detached] = await worktrees.listWorktrees();
  assert.ok(detached);
  assert.equal(detached.branch, undefined);
  await assert.rejects(
    () => worktrees.removeWorktree(detached, { deleteBranch: false }),
    /Save its commit/,
  );
  await run(path, "branch", "save-detached");
  await worktrees.removeWorktree(detached, { deleteBranch: false });
  assert.equal((await worktrees.listWorktrees()).length, 1);
});

test("the slash command requires final removal confirmation and keeps the branch by default", async (t) => {
  const { repo, worktrees, run, exec } = await worktreeFixture(t);
  const plan = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  await worktrees.createWorktree(plan);
  let handler: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"] | undefined;
  const pi: Pick<ExtensionAPI, "exec" | "registerCommand"> = {
    exec,
    registerCommand: (name, command) => {
      assert.equal(name, "worktrees");
      handler = command.handler;
    },
  };
  piWorktreesExtension(pi as ExtensionAPI);
  assert.ok(handler);
  let selections = 0;
  let confirmRemoval = false;
  const ui: Pick<ExtensionCommandContext["ui"], "custom" | "select" | "notify"> = {
    custom: overlayInput(() => (selections++ === 0 ? ["\x1b[B", "\r"] : ["\x1b"])),
    select: async (title, choices) => {
      assert.equal(choices[0], "Cancel");
      if (title.startsWith("Checkout:")) {
        assert.ok(choices.includes("Copy worktree path"));
        return choices.find((choice) => choice === "Remove worktree");
      }
      if (title.startsWith("Confirm removal")) return choices[confirmRemoval ? 1 : 0];
      return choices[1];
    },
    notify: (message, level) => {
      assert.equal(level, "info", message);
    },
  };
  const ctx = {
    mode: "tui",
    cwd: repo,
    waitForIdle: async () => {},
    ui,
  } as ExtensionCommandContext;
  await handler("", ctx);
  assert.equal((await worktrees.listWorktrees()).length, 2);
  selections = 0;
  confirmRemoval = true;
  await handler("", ctx);
  assert.equal((await worktrees.listWorktrees()).length, 1);
  assert.equal(await run(repo, "branch", "--list", "topic"), "topic");
});

test("GitHub creation uses the issue suggestion and asks before fetching a PR", async (t) => {
  const { repo, worktrees, run, exec } = await worktreeFixture(t);
  await run(repo, "remote", "add", "origin", "https://github.com/example/project.git");
  await run(repo, "switch", "-c", "pr-head");
  await run(repo, "commit", "--allow-empty", "-m", "PR changes");
  const head = await run(repo, "rev-parse", "HEAD");
  await run(repo, "switch", "main");
  let handler: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"] | undefined;
  let kind: "issue" | "pr" = "issue";
  let fetchApproved = false;
  let fetches = 0;
  const pi: Pick<ExtensionAPI, "exec" | "registerCommand"> = {
    exec: async (command, args, options) => {
      if (command === "gh") {
        assert.equal(args[0], kind);
        const noun = kind === "issue" ? "issues" : "pull";
        return {
          code: 0,
          killed: false,
          truncated: false,
          stderr: "",
          stdout: JSON.stringify({
            number: 42,
            title: "Better worktrees",
            url: `https://github.com/example/project/${noun}/42`,
            headRefOid: head,
          }),
        };
      }
      if (command === "git" && args[0] === "fetch") {
        assert.ok(fetchApproved);
        const [pullRef, fetchedRef] = (args.at(-1) ?? "").split(":");
        assert.equal(pullRef, "refs/pull/42/head");
        assert.ok(fetchedRef);
        assert.match(fetchedRef, /^refs\/pi-worktrees\/pull\//);
        fetches++;
        await run(repo, "update-ref", fetchedRef, head);
        return { code: 0, stdout: "", stderr: "", killed: false, truncated: false };
      }
      return exec(command, args, options);
    },
    registerCommand: (_name, command) => {
      handler = command.handler;
    },
  };
  piWorktreesExtension(pi as ExtensionAPI);
  assert.ok(handler);
  let selected = false;
  const ui: Pick<
    ExtensionCommandContext["ui"],
    "custom" | "notify" | "input" | "confirm" | "setStatus"
  > = {
    custom: overlayInput(() => {
      if (selected) return ["\x1b"];
      selected = true;
      return [kind === "issue" ? "i" : "p"];
    }),
    input: async (title) => (title.includes("number in origin") ? "42" : ""),
    confirm: async (title) => (title === "Fetch pull request head?" ? fetchApproved : true),
    notify: (message, level) => {
      assert.equal(level, "info", message);
    },
    setStatus: () => {},
  };
  const ctx = {
    mode: "tui",
    cwd: repo,
    waitForIdle: async () => {},
    ui,
  } as ExtensionCommandContext;
  await handler("", ctx);
  assert.equal(
    await run(repo, "rev-parse", "issue/42-better-worktrees"),
    await run(repo, "rev-parse", "main"),
  );
  assert.equal(fetches, 0);

  kind = "pr";
  selected = false;
  await handler("", ctx);
  assert.equal(fetches, 0);
  assert.equal((await worktrees.listWorktrees()).length, 2);

  fetchApproved = true;
  selected = false;
  await handler("", ctx);
  assert.equal(fetches, 1);
  assert.equal(await run(repo, "rev-parse", "pr/42-better-worktrees"), head);
  assert.equal((await worktrees.listWorktrees()).length, 3);
});
