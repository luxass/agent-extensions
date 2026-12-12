import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const mpl = join(root, "vendor/mpl");
const destination = join(root, "packages/pi/charts/src/vendor/mpl");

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
      "scripts",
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
