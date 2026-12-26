import { expect, it, vi } from "vitest";

import type { PiExec } from "../src/git-worktrees.ts";
import { canOpenWorktreeInRex, openWorktreeInRex } from "../src/rex-worktrees.ts";
import { execResult } from "./worktree-fixture.ts";

const path = "/tmp/worktree with spaces; echo not-a-command";
const env = { REX_BIN_DIR: "/tmp/Rex Bin", REX_SESSION: "session:dev", REX_BLOCK: "block:pi" };

it("Rex actions require a block, not a session variable", () => {
  expect(canOpenWorktreeInRex({})).toBe(false);
  expect(canOpenWorktreeInRex({ REX_BLOCK: "block:pi" })).toBe(true);
  expect(canOpenWorktreeInRex({ REX_SESSION: "session:dev" })).toBe(false);
  expect(canOpenWorktreeInRex(env)).toBe(true);
});

it.each([
  { env: { REX_BLOCK: "block:pi" }, file: "rex", session: [] },
  { env, file: "/tmp/Rex Bin/rex", session: ["--session=session:dev"] },
])("$file receives a literal path and optional session", async ({ env, file, session }) => {
  const exec = vi.fn<PiExec>().mockResolvedValue(execResult(""));
  await openWorktreeInRex(exec, path, env);
  expect(exec).toHaveBeenCalledExactlyOnceWith(
    file,
    ["--autostart=false", "run", ...session, `--cwd=${path}`, "--keep-open", "--", "pi"],
    { timeout: 15_000 },
  );
});

it("refuses to start Rex outside a Rex pane and reports a failed launch", async () => {
  await expect(
    openWorktreeInRex(async () => expect.fail("must not launch Rex"), path, {}),
  ).rejects.toThrow(/inside Rex/);
  await expect(
    openWorktreeInRex(async () => execResult("", 1, "private server details"), path, env),
  ).rejects.toThrow(/could not open a new Pi tab/);
});
