import { describe, expect, it, vi } from "vitest";

import workerConfigurationGuard, {
  findWorkerConfigurationMutation,
  isProtectedPath,
  type WorkerConfigurationMutation,
} from "../src/worker-configuration-guard.ts";

describe("isProtectedPath", () => {
  it("matches the file by name in any directory, with OpenCode's @ prefix or backslashes", () => {
    for (const path of [
      "worker-configuration.d.ts",
      "apps/api/worker-configuration.d.ts",
      "@apps/api/worker-configuration.d.ts",
      "apps\\api\\worker-configuration.d.ts",
    ]) {
      expect(isProtectedPath(path), path).toBe(true);
    }
  });

  it("ignores other files, other cases, and non-strings", () => {
    for (const path of [
      "worker-configuration.d.ts.bak",
      "worker-configuration.ts",
      "Worker-Configuration.d.ts",
      "worker-configuration.d.ts/",
      undefined,
      42,
    ]) {
      expect(isProtectedPath(path), String(path)).toBe(false);
    }
  });
});

describe("findWorkerConfigurationMutation", () => {
  const blocked: [command: string, mutation: WorkerConfigurationMutation][] = [
    ["echo '{}' > worker-configuration.d.ts", "output-redirection"],
    ["cat types.d.ts >> apps/api/worker-configuration.d.ts", "output-redirection"],
    ["wrangler types 2> worker-configuration.d.ts", "output-redirection"],
    ["rm -f worker-configuration.d.ts", "direct-file-command"],
    ["cd apps/api && touch worker-configuration.d.ts", "direct-file-command"],
    ["echo x | tee worker-configuration.d.ts", "direct-file-command"],
    ["truncate -s 0 worker-configuration.d.ts", "direct-file-command"],
    ["dd if=/dev/zero of=worker-configuration.d.ts count=1", "direct-file-command"],
    ["sed -i 's/a/b/' worker-configuration.d.ts", "in-place-edit"],
    ["perl -i -pe 's/a/b/' worker-configuration.d.ts", "in-place-edit"],
    ["sed --in-place=.bak 's/a/b/' worker-configuration.d.ts", "in-place-edit"],
    ["cp /tmp/types.d.ts worker-configuration.d.ts", "copy-destination"],
    ["mv -f new.d.ts apps/api/worker-configuration.d.ts", "copy-destination"],
    ["ls\nrm worker-configuration.d.ts", "direct-file-command"],
    // Quotes and escapes are removed before matching, like the shell does.
    ['rm "worker-configuration.d.ts"', "direct-file-command"],
    ["rm 'apps/api/worker-configuration.d.ts'", "direct-file-command"],
    ['rm "worker-"configuration.d.ts', "direct-file-command"],
    ["rm worker'-config'uration.d.ts", "direct-file-command"],
    ["rm worker-configuration.d\\.ts", "direct-file-command"],
    ["rm \\w\\o\\r\\k\\e\\r-configuration.d.ts", "direct-file-command"],
    ['echo x > "worker-configuration".d."ts"', "output-redirection"],
    ["cp a.d.ts apps\\\\api\\\\worker-configuration.d.ts", "copy-destination"],
    ['dd if=a of="worker-configuration.d.ts"', "direct-file-command"],
  ];
  for (const [command, mutation] of blocked) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      expect(findWorkerConfigurationMutation(command)).toBe(mutation);
    });
  }

  const allowed = [
    "cat worker-configuration.d.ts",
    "grep -n Env apps/api/worker-configuration.d.ts",
    "wrangler types",
    "cp worker-configuration.d.ts /tmp/backup.d.ts",
    "sed -n 1,20p worker-configuration.d.ts",
    "rm Worker-Configuration.d.ts",
    "rm worker-configuration.d.ts.bak",
    "echo worker-configuration.d.ts > notes.txt",
    "rm 'worker configuration.d.ts'",
    "",
  ];
  for (const command of allowed) {
    it(`allows ${JSON.stringify(command)}`, () => {
      expect(findWorkerConfigurationMutation(command)).toBeUndefined();
    });
  }
});

/** Regular expression tests while checking `command`. The tokenizer runs one per character. */
function regexTests(command: string): number {
  const spy = vi.spyOn(RegExp.prototype, "test");
  try {
    findWorkerConfigurationMutation(command);
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

describe("findWorkerConfigurationMutation work", () => {
  // OpenCode checks every shell command, and agents write files with large heredocs.
  const body = "const greeting = 'hello world'; // a line of generated code\n".repeat(4000);

  it("does not tokenize a large command that cannot name the file", () => {
    const command = `cat > src/greeting.ts <<'EOF'\n${body}EOF`;
    expect(command.length).toBeGreaterThan(200_000);
    const tests = regexTests(command);
    expect(tests, `${tests} regular expression tests`).toBeLessThan(100);
  });

  it("still checks a large command that names the file", () => {
    const command = `cat > apps/api/worker-configuration.d.ts <<'EOF'\n${body}EOF`;
    expect(findWorkerConfigurationMutation(command)).toBe("output-redirection");
    const quoted = `cat > "worker-"configuration.d.ts <<'EOF'\n${body}EOF`;
    expect(findWorkerConfigurationMutation(quoted)).toBe("output-redirection");
  });
});

type Evaluate = (event: {
  action: string;
  resources: string[];
  effect?: string;
  message?: string;
}) => void;

/** Runs the plugin's setup against a fake permission API and returns its evaluate hook. */
async function evaluateHook(): Promise<Evaluate> {
  let evaluate: Evaluate | undefined;
  const ctx = {
    permission: {
      hook: async (name: string, handler: Evaluate) => {
        expect(name).toBe("evaluate");
        evaluate = handler;
        return { dispose() {} };
      },
    },
  };
  await workerConfigurationGuard.setup(ctx as never);
  if (!evaluate) expect.fail("Missing evaluate");
  return evaluate;
}

describe("worker configuration guard plugin", () => {
  it("denies edits and shell commands that change the file", async () => {
    const evaluate = await evaluateHook();
    for (const [action, resource] of [
      ["edit", "apps/api/worker-configuration.d.ts"],
      ["shell", "rm worker-configuration.d.ts"],
    ]) {
      const event: Parameters<Evaluate>[0] = {
        action: action!,
        resources: ["src/index.ts", resource!],
      };
      evaluate(event);
      expect(
        { effect: event.effect, blocked: event.message?.startsWith("BLOCKED:") },
        `${action} ${resource}`,
      ).toStrictEqual({ effect: "deny", blocked: true });
    }
  });

  it("leaves other permissions alone", async () => {
    const evaluate = await evaluateHook();
    for (const [action, resource] of [
      ["edit", "src/index.ts"],
      ["shell", "cat worker-configuration.d.ts"],
      ["read", "worker-configuration.d.ts"],
    ]) {
      const event: Parameters<Evaluate>[0] = { action: action!, resources: [resource!] };
      evaluate(event);
      expect(event.effect, `${action} ${resource}`).toBeUndefined();
    }
  });
});
