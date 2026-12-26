import { expect, it } from "vitest";

import type { PiExec } from "../src/git-worktrees.ts";
import { canOpenWorktreeInRex, openWorktreeInRex } from "../src/rex-worktrees.ts";

const path = "/tmp/worktree with spaces; echo not-a-command";
const env = { REX_BIN_DIR: "/tmp/Rex Bin", REX_SESSION: "session:dev", REX_BLOCK: "block:pi" };

it("Rex actions require a block, not a session variable", () => {
  expect(canOpenWorktreeInRex({})).toBe(false);
  expect(canOpenWorktreeInRex({ REX_BLOCK: "block:pi" })).toBe(true);
  expect(canOpenWorktreeInRex({ REX_SESSION: "session:dev" })).toBe(false);
  expect(canOpenWorktreeInRex(env)).toBe(true);
});

it("lets Rex resolve the session from the current block when REX_SESSION is absent", async () => {
  const exec: PiExec = async (file, args) => {
    expect(file).toBe("rex");
    expect(args).toStrictEqual([
      "--autostart=false",
      "run",
      `--cwd=${path}`,
      "--keep-open",
      "--",
      "pi",
    ]);
    return { code: 0, stdout: "", stderr: "", killed: false, truncated: false };
  };
  await openWorktreeInRex(exec, path, { REX_BLOCK: "block:pi" });
});

it("opens a new Pi tab in the current Rex session and passes paths as arguments", async () => {
  let called = false;
  const exec: PiExec = async (file, args, options) => {
    called = true;
    expect(file).toBe("/tmp/Rex Bin/rex");
    expect(args).toStrictEqual([
      "--autostart=false",
      "run",
      "--session=session:dev",
      `--cwd=${path}`,
      "--keep-open",
      "--",
      "pi",
    ]);
    expect(options?.timeout).toBe(15_000);
    return { code: 0, stdout: "", stderr: "", killed: false, truncated: false };
  };
  await openWorktreeInRex(exec, path, env);
  expect(called).toBeTruthy();
});

it("refuses to start Rex outside a Rex pane and reports a failed launch", async () => {
  await expect(
    openWorktreeInRex(async () => expect.fail("must not launch Rex"), path, {}),
  ).rejects.toThrow(/inside Rex/);
  await expect(
    openWorktreeInRex(
      async () => ({
        code: 1,
        stdout: "",
        stderr: "private server details",
        killed: false,
        truncated: false,
      }),
      path,
      env,
    ),
  ).rejects.toThrow(/could not open a new Pi tab/);
});
