import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { getKeybindings, type TUI } from "@earendil-works/pi-tui";
import { expect, it, type TestContext } from "vitest";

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
      expect(options?.overlay).toBe(true);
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
          if (!finished) expect.fail("The overlay did not finish");
        })
        .catch(reject);
    });
}

async function worktreeFixture(t: TestContext) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-worktrees-")));
  t.onTestFinished(() => rm(temp, { recursive: true, force: true }));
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
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const repo = join(temp, "my repo");
  await run(temp, "init", "-b", "main", repo);
  await writeFile(join(repo, ".gitignore"), "*.ignored\n");
  await run(repo, "add", ".gitignore");
  await run(repo, "commit", "-m", "Initial commit");
  return { temp, repo, exec, run, worktrees: new GitWorktrees(exec, repo, "", "") };
}

it("creation uses the sibling layout and default base, including from a linked checkout", async (t) => {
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
  expect(plan.path).toBe(join(`${repo}.worktrees`, "feature-foo-bar"));
  await worktrees.createWorktree(plan);
  expect(await run(plan.path, "symbolic-ref", "--short", "HEAD")).toBe(branch);
  expect(await run(plan.path, "rev-parse", "HEAD")).toBe(main);

  const linked = new GitWorktrees(exec, plan.path, "", "");
  const explicit = await linked.planWorktreeCreation({
    branch: "review",
    directory: "review name",
    base: "not-the-default",
  });
  expect(explicit.path).toBe(join(`${repo}.worktrees`, "review name"));
  await linked.createWorktree(explicit);
  expect(await run(explicit.path, "rev-parse", "HEAD")).toBe(
    await run(repo, "rev-parse", "not-the-default"),
  );
  expect(await run(repo, "symbolic-ref", "--short", "HEAD")).toBe("not-the-default");
});

it("creation reuses an existing local branch and handles .bare and WT_DIR layouts", async (t) => {
  const { temp, repo, run, exec } = await worktreeFixture(t);
  const root = join(temp, "canonical");
  await mkdir(root);
  await run(repo, "clone", "--bare", repo, join(root, ".bare"));
  await writeFile(join(root, ".git"), "gitdir: ./.bare\n");
  const bare = new GitWorktrees(exec, root, "", "");
  expect(await bare.listWorktrees()).toStrictEqual([]);
  await run(root, "branch", "existing");
  const plan = await bare.planWorktreeCreation({
    branch: "existing",
    directory: "existing",
    base: "unused-base",
  });
  expect(plan.kind).toBe("existing");
  expect(plan.path).toBe(join(root, "existing"));
  await bare.createWorktree(plan);
  expect(await run(plan.path, "symbolic-ref", "--short", "HEAD")).toBe("existing");
  expect((await bare.listWorktrees()).map((tree) => [tree.path, tree.primary])).toStrictEqual([
    [plan.path, false],
  ]);

  const override = new GitWorktrees(exec, plan.path, "../custom worktrees", "");
  expect(
    (await override.planWorktreeCreation({ branch: "next", directory: "next", base: "" })).path,
  ).toBe(join(root, "custom worktrees", "next"));
});

it("creation rejects invalid input and never reuses an occupied destination", async (t) => {
  const { temp, repo, worktrees } = await worktreeFixture(t);
  await expect(
    worktrees.planWorktreeCreation({ branch: "--force", directory: "topic", base: "" }),
  ).rejects.toThrow(/Invalid worktree branch/);
  await expect(
    worktrees.planWorktreeCreation({ branch: "topic", directory: "../outside", base: "" }),
  ).rejects.toThrow(/Invalid worktree directory/);
  await expect(
    worktrees.planWorktreeCreation({ branch: "topic", directory: "topic", base: "--all" }),
  ).rejects.toThrow(/does not resolve to a commit/);
  const plan = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  await mkdir(`${repo}.worktrees`);
  await symlink(join(temp, "missing"), plan.path);
  await expect(worktrees.createWorktree(plan)).rejects.toThrow(/destination already exists/);
});

it("fetch updates and prunes origin and creation prefers the local counterpart of origin HEAD", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  await expect(worktrees.fetchOriginRefs()).rejects.toThrow(/has no origin remote/);
  const remote = join(temp, "origin.git");
  await run(repo, "clone", "--bare", repo, remote);
  await run(remote, "branch", "trunk");
  await run(remote, "branch", "obsolete");
  await run(repo, "remote", "add", "origin", remote);
  await worktrees.fetchOriginRefs();
  expect(await run(repo, "rev-parse", "refs/remotes/origin/obsolete")).toBeTruthy();
  await run(remote, "branch", "-d", "obsolete");
  await worktrees.fetchOriginRefs();
  expect(await run(repo, "for-each-ref", "refs/remotes/origin/obsolete")).toBe("");
  await run(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  const remoteBase = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  expect(remoteBase.kind === "new" && remoteBase.base).toBe("refs/remotes/origin/trunk");
  await run(repo, "branch", "trunk");
  const localBase = await worktrees.planWorktreeCreation({
    branch: "topic",
    directory: "topic",
    base: "",
  });
  expect(localBase.kind === "new" && localBase.base).toBe("refs/heads/trunk");
});

it("count status records once, including renames, conflicts and unusual paths", () => {
  expect(
    parseWorktreeChanges("MM both\0R  new\0?? old\0?? a\nb\0!! build/\0UU merge\0"),
  ).toStrictEqual({
    total: 5,
    staged: 2,
    modified: 2,
    untracked: 1,
    ignored: 1,
  });
  for (const invalid of ["?? partial", "R  missing-source\0", "XX unknown\0"]) {
    expect(parseWorktreeChanges(invalid)).toBeUndefined();
  }
});

it("show inventory first, bound status checks and discard cancelled results", async (t) => {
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
  if (!tree) expect.fail("Missing tree");
  expect(tree.status).toBe("loading");
  expect(checks).toBe(0);
  expect(git.worktreeRemovalBlocker({ ...tree, primary: false, current: false })).toBeTruthy();
  await git.loadWorktreeStatuses([tree, tree, tree, tree], controller.signal, () => {
    updates++;
  });
  expect(checks).toBe(3);
  expect(updates).toBe(0);
});

it("a truncated status cannot authorize removal", async (t) => {
  const { repo, exec, run } = await worktreeFixture(t);
  await run(repo, "worktree", "add", "-b", "partial", "../partial");
  const git = new GitWorktrees(async (command, args, options) => {
    const result = await exec(command, args, options);
    return args[0] === "status" ? { ...result, truncated: true } : result;
  }, repo);
  const [, target] = await git.listWorktrees();
  if (!target) expect.fail("Missing target");
  await expect(git.removeWorktree(target, { deleteBranch: false })).rejects.toThrow(
    /status is unavailable/,
  );
});

it("removal protects the current, primary, locked, missing, changed, and ignored-file checkouts", async (t) => {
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
  if (!primary || !current) expect.fail("Expected both the primary and current worktrees");
  await expect(fromTopic.removeWorktree(current, { deleteBranch: true })).rejects.toThrow(
    /current Pi worktree/,
  );
  await expect(fromTopic.removeWorktree(primary, { deleteBranch: true })).rejects.toThrow(
    /primary checkout/,
  );

  const [, clean] = await worktrees.listWorktrees();
  if (!clean) expect.fail("Missing clean");
  await run(repo, "worktree", "lock", "--reason", "release testing", plan.path);
  expect((await worktrees.listWorktrees())[1]?.lockReason).toBe("release testing");
  await expect(worktrees.removeWorktree(clean, { deleteBranch: true })).rejects.toThrow(
    /locked worktree/,
  );
  await run(repo, "worktree", "unlock", plan.path);
  for (const filename of ["untracked", "build.ignored", ".gitignore"]) {
    const path = join(plan.path, filename);
    await writeFile(path, "user files");
    await expect(worktrees.removeWorktree(clean, { deleteBranch: true })).rejects.toThrow(
      /changed, untracked, or ignored files/,
    );
    if (filename === ".gitignore") await run(plan.path, "restore", filename);
    else await rm(path);
  }
  await rm(plan.path, { recursive: true });
  const [, missing] = await worktrees.listWorktrees();
  if (!missing) expect.fail("Expected the missing worktree to be listed");
  expect(missing.prunable).toBe(true);
  expect(missing.pruneReason).toBeTruthy();
  await expect(worktrees.removeWorktree(missing, { deleteBranch: true })).rejects.toThrow(
    /status is unavailable/,
  );
});

it("removal uses the exact path and Git keeps an unmerged branch", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  const first = join(temp, "first", "same\nname");
  const second = join(temp, "second", "same\nname");
  await run(repo, "worktree", "add", "-b", "first", first);
  await run(repo, "worktree", "add", "-b", "second", second);
  const target = async (path: string) => {
    const entry = (await worktrees.listWorktrees()).find((entry) => entry.path === path);
    if (!entry) expect.fail("Missing entry");
    return entry;
  };
  const oldSecond = await target(second);
  await run(second, "commit", "--allow-empty", "-m", "Unmerged commit");
  await expect(worktrees.removeWorktree(oldSecond, { deleteBranch: true })).rejects.toThrow(
    /changed since selection/,
  );
  expect(
    (await worktrees.removeWorktree(await target(second), { deleteBranch: true })) ?? "",
  ).toMatch(/Kept local branch after worktree removal: second/);
  expect(await run(repo, "branch", "--list", "second")).toBe("second");
  await worktrees.removeWorktree(await target(first), { deleteBranch: true });
  expect(await run(repo, "branch", "--list", "first")).toBe("");
});

it("removal preserves detached commits until a branch or tag contains them", async (t) => {
  const { temp, repo, run, worktrees } = await worktreeFixture(t);
  const path = join(temp, "detached");
  await run(repo, "worktree", "add", "--detach", path, "main");
  await run(path, "commit", "--allow-empty", "-m", "Detached commit");
  const [, detached] = await worktrees.listWorktrees();
  if (!detached) expect.fail("Missing detached");
  expect(detached.branch).toBeUndefined();
  await expect(worktrees.removeWorktree(detached, { deleteBranch: false })).rejects.toThrow(
    /Save its commit/,
  );
  await run(path, "branch", "save-detached");
  await worktrees.removeWorktree(detached, { deleteBranch: false });
  expect(await worktrees.listWorktrees()).toHaveLength(1);
});

it("the slash command requires final removal confirmation and keeps the branch by default", async (t) => {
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
      expect(name).toBe("worktrees");
      handler = command.handler;
    },
  };
  piWorktreesExtension(pi as ExtensionAPI);
  if (!handler) expect.fail("Missing handler");
  let selections = 0;
  let confirmRemoval = false;
  const ui: Pick<ExtensionCommandContext["ui"], "custom" | "select" | "notify"> = {
    custom: overlayInput(() => (selections++ === 0 ? ["\x1b[B", "\r"] : ["\x1b"])),
    select: async (title, choices) => {
      expect(choices[0]).toBe("Cancel");
      if (title.startsWith("Checkout:")) {
        expect(choices).toContain("Copy worktree path");
        return choices.find((choice) => choice === "Remove worktree");
      }
      if (title.startsWith("Confirm removal")) return choices[confirmRemoval ? 1 : 0];
      return choices[1];
    },
    notify: (message, level) => {
      expect(level, message).toBe("info");
    },
  };
  const ctx = {
    mode: "tui",
    cwd: repo,
    waitForIdle: async () => {},
    ui,
  } as ExtensionCommandContext;
  await handler("", ctx);
  expect(await worktrees.listWorktrees()).toHaveLength(2);
  selections = 0;
  confirmRemoval = true;
  await handler("", ctx);
  expect(await worktrees.listWorktrees()).toHaveLength(1);
  expect(await run(repo, "branch", "--list", "topic")).toBe("topic");
});

it("GitHub creation uses the issue suggestion and asks before fetching a PR", async (t) => {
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
        expect(args[0]).toBe(kind);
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
        expect(fetchApproved).toBeTruthy();
        const [pullRef, fetchedRef] = (args.at(-1) ?? "").split(":");
        expect(pullRef).toBe("refs/pull/42/head");
        if (!fetchedRef) expect.fail("Missing fetchedRef");
        expect(fetchedRef).toMatch(/^refs\/pi-worktrees\/pull\//);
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
  if (!handler) expect.fail("Missing handler");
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
      expect(level, message).toBe("info");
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
  expect(await run(repo, "rev-parse", "issue/42-better-worktrees")).toBe(
    await run(repo, "rev-parse", "main"),
  );
  expect(fetches).toBe(0);

  kind = "pr";
  selected = false;
  await handler("", ctx);
  expect(fetches).toBe(0);
  expect(await worktrees.listWorktrees()).toHaveLength(2);

  fetchApproved = true;
  selected = false;
  await handler("", ctx);
  expect(fetches).toBe(1);
  expect(await run(repo, "rev-parse", "pr/42-better-worktrees")).toBe(head);
  expect(await worktrees.listWorktrees()).toHaveLength(3);
});
