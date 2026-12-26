import type { SourceInfo, Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";

import { countingTheme } from "../../../shared/pi-test-utils/test/counting-theme.ts";
import { ResourcesDialog } from "../src/dialog.ts";
import type { LoaderDiagnostic, ResourceSnapshot, ResourceTool } from "../src/resources.ts";

/** Key sequences the dialog reads with Pi's default keybindings. */
export const KEYS = {
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  pageUp: "\u001b[5~",
  pageDown: "\u001b[6~",
  home: "\u001b[H",
  end: "\u001b[F",
  tab: "\t",
  escape: "\u001b",
};

const EXPOSURES = ["direct", "model-only", "codemode", "deferred", "hidden"] as const;

const DESCRIPTIONS = [
  "Read the contents of a file. Supports text files and images. Output is truncated to 2000 lines or 50KB, whichever is hit first.",
  "Execute a bash command in the current working directory. Returns stdout and stderr.",
  "  Edit a single file using exact text replacement. Every edit must match a unique, non-overlapping region of the original file.  ",
  "Search the web.",
];

/** `count` tools with a mix of exposures, active states, and long and short descriptions. */
function sampleTools(count: number): ResourceTool[] {
  return Array.from({ length: count }, (_, index) => ({
    name:
      index % 9 === 4 ? `a_rather_long_tool_name_number_${index}_for_wrapping` : `tool_${index}`,
    description: DESCRIPTIONS[index % DESCRIPTIONS.length]!,
    exposure: EXPOSURES[index % EXPOSURES.length]!,
    active: index % 3 !== 0,
  }));
}

function localExtension(path: string): SourceInfo {
  return { path, source: "local", scope: "project", origin: "top-level" };
}

function packageExtension(name: string, entry: string): SourceInfo {
  return {
    path: `/opt/pi/packages/${name}/src/${entry}`,
    source: `npm:@scope/${name}`,
    scope: "user",
    origin: "package",
    baseDir: `/opt/pi/packages/${name}`,
  };
}

/** Paths outside the home directory, so the output does not depend on the machine. */
function sampleExtensions(): SourceInfo[] {
  return [
    localExtension("/work/project/.pi/extensions/bookmarks.ts"),
    localExtension("/work/project/.pi/extensions/notes/index.ts"),
    packageExtension("pi-voice", "index.ts"),
    packageExtension("pi-voice", "recorder.ts"),
    packageExtension("pi-btw", "index.ts"),
    { path: "builtin:web-search", source: "builtin", scope: "user", origin: "top-level" },
  ];
}

function sampleDiagnostics(): LoaderDiagnostic[] {
  return [
    {
      resource: "Extensions",
      type: "error",
      message: "Failed to load extension: Cannot find module 'missing'",
      path: "/work/project/.pi/extensions/broken.ts",
    },
    {
      resource: "Skills",
      type: "collision",
      message: 'Skill name "commit" is used twice.',
      collision: {
        resourceType: "skill",
        name: "commit",
        winnerPath: "/work/project/.pi/skills/commit/SKILL.md",
        loserPath: "/opt/pi/skills/commit/SKILL.md",
      },
    },
  ];
}

/** A snapshot with every tab filled in. */
export function sampleResources(toolCount = 24): ResourceSnapshot {
  return {
    tools: sampleTools(toolCount),
    context: [
      "AGENTS.md",
      "../.pi/agent/AGENTS.md",
      "docs/a/very/long/path/".repeat(6) + "AGENTS.md",
    ],
    skills: Array.from({ length: 23 }, (_, index) => `skill-${index}`),
    extensions: sampleExtensions(),
    diagnostics: sampleDiagnostics(),
  };
}

interface DialogSetup {
  resources?: ResourceSnapshot;
  theme?: Theme;
  /** Terminal rows. */
  rows?: number;
}

/** Opens a dialog on a small fake of Pi's TUI, the way `/resources` does. */
export function openDialog(setup: DialogSetup = {}) {
  let closed = false;
  const dialog = new ResourcesDialog({
    tui: { terminal: { rows: setup.rows ?? 40 }, requestRender() {} } as never,
    theme: setup.theme ?? countingTheme().theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    resources: setup.resources ?? sampleResources(),
    done: () => {
      closed = true;
    },
  });
  return { dialog, closed: () => closed };
}
