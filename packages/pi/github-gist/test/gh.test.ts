import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { GhError, runGh } from "../src/gh.ts";

it("runGh reports the CLI error when gh exits before reading a large request", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gist-gh-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(dir, process.platform === "win32" ? "gh.exe" : "gh"));
  const path = process.env.PATH;
  try {
    process.env.PATH = dir;
    const args = ["-e", 'console.error("gh: Not signed in"); process.exit(1)'];
    await expect(runGh(args, "x".repeat(5_000_000))).rejects.toThrow(new GhError("Not signed in"));
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});
