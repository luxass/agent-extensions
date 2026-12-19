import { join } from "node:path";

import type { PiExec } from "./git-worktrees.ts";

type RexEnvironment = Partial<Record<"REX_BIN_DIR" | "REX_BLOCK" | "REX_SESSION", string>>;

export function canOpenWorktreeInRex(env: RexEnvironment = process.env): boolean {
  return Boolean(env.REX_BLOCK);
}

/**
 * Open a fresh Pi session in a new tab of the current Rex session.
 */
export async function openWorktreeInRex(
  exec: PiExec,
  path: string,
  env: RexEnvironment = process.env,
): Promise<void> {
  if (!canOpenWorktreeInRex(env)) throw new Error("Open Pi inside Rex to launch a new Rex tab.");
  const binary = env.REX_BIN_DIR ? join(env.REX_BIN_DIR, "rex") : "rex";
  const result = await exec(
    binary,
    [
      "--autostart=false",
      "run",
      // Newer Rex versions resolve the session from REX_BLOCK.
      ...(env.REX_SESSION ? [`--session=${env.REX_SESSION}`] : []),
      `--cwd=${path}`,
      "--keep-open",
      "--",
      "pi",
    ],
    { timeout: 15_000 },
  );
  if (result.code !== 0)
    throw new Error(
      "Rex could not open a new Pi tab. Make sure the current Rex session still exists.",
    );
}
