import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

const [extension, scenario] = process.argv.slice(2);
if (!extension || !scenario || !/^[\w-]+$/.test(scenario)) {
  throw new Error("Usage: node scripts/pi-live/launch.ts <extension.ts> <scenario-name>");
}
const root = resolve(import.meta.dirname, "../..");
const handler = realpathSync(resolve(root, `.pi-live/${scenario}.mjs`));
const anchor = process.env.REX_BLOCK;
if (!anchor) throw new Error("Run the Pi check from a Rex block");

// Start directly, without a login shell or the caller's provider credentials.
execFileSync(
  "rex",
  [
    "split",
    "--block",
    anchor,
    "--focus=false",
    "--json",
    "--shell=none",
    "--",
    "/usr/bin/env",
    "-i",
    `PATH=${process.env.PATH}`,
    `TERM=${process.env.TERM ?? "xterm-256color"}`,
    "LANG=en_US.UTF-8",
    process.execPath,
    resolve(import.meta.dirname, "server.ts"),
    realpathSync(extension),
    handler,
  ],
  { stdio: "inherit" },
);
