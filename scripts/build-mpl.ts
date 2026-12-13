import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const mpl = join(root, "vendor/mpl");
const destination = join(root, "packages/pi/charts/src/vendor/mpl");
const patches = join(root, "patches/mpl");

// The publish job executes these scripts. Review changes before updating the digests.
const buildScripts = {
  "scripts/build_browser.ts": "5d06f25fe40a9357b5330fd83b44c0ba2eda7c0050c6556078b59be000c8ce6e",
  "scripts/build_package.ts": "d8c1bb1acfe036cd2f3218182b8acdfcf42516cf5c68b4e96dee35f47dd6a972",
};

// Release checkouts do not fetch submodules. Never reset an existing checkout.
if (!existsSync(join(mpl, ".git"))) {
  execFileSync("git", ["submodule", "update", "--init", "--checkout", "--", "vendor/mpl"], {
    cwd: root,
    stdio: "inherit",
  });
}
const pinned = execFileSync("git", ["rev-parse", ":vendor/mpl"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: mpl, encoding: "utf8" }).trim();
if (revision !== pinned) {
  throw new Error(
    "Unexpected mpl revision. Run git submodule update --init -- vendor/mpl to use the pinned commit.",
  );
}

// Upstream looks for node_modules/.bin/tsc next to its sources. Build a clean
// snapshot with the workspace compiler, without modifying the submodule.
const work = mkdtempSync(join(tmpdir(), "pi-charts-mpl-"));
try {
  const archive = execFileSync(
    "git",
    [
      "archive",
      pinned,
      "src",
      ...Object.keys(buildScripts),
      "package.json",
      "tsconfig.json",
      "tsconfig.build.json",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ],
    {
      cwd: mpl,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  execFileSync("tar", ["-xf", "-"], { cwd: work, input: archive });
  for (const patch of readdirSync(patches)
    .filter((name) => name.endsWith(".patch"))
    .toSorted()) {
    execFileSync("git", ["apply", "--whitespace=error", join(patches, patch)], {
      cwd: work,
      stdio: "inherit",
    });
  }
  for (const [file, digest] of Object.entries(buildScripts)) {
    const actual = createHash("sha256")
      .update(readFileSync(join(work, file)))
      .digest("hex");
    if (actual !== digest)
      throw new Error(`Review the changed mpl build script before running it: ${file}`);
  }
  symlinkSync(join(root, "node_modules"), join(work, "node_modules"), "junction");
  execFileSync(process.execPath, ["scripts/build_package.ts"], { cwd: work, stdio: "inherit" });

  const browser = join(work, "dist/browser");
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    cpSync(join(work, file), join(browser, file));
  }
  rmSync(destination, { recursive: true, force: true });
  cpSync(browser, destination, { recursive: true });
} finally {
  rmSync(work, { recursive: true, force: true });
}
