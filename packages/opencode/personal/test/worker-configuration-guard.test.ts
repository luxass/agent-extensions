import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";

import workerConfigurationGuard, {
  findWorkerConfigurationMutation,
  isProtectedPath,
  type WorkerConfigurationMutation,
} from "../src/worker-configuration-guard.ts";

describe("isProtectedPath", () => {
  test("matches the file by name in any directory, with OpenCode's @ prefix or backslashes", () => {
    for (const path of [
      "worker-configuration.d.ts",
      "apps/api/worker-configuration.d.ts",
      "@apps/api/worker-configuration.d.ts",
      "apps\\api\\worker-configuration.d.ts",
    ]) {
      assert.equal(isProtectedPath(path), true, path);
    }
  });

  test("ignores other files, other cases, and non-strings", () => {
    for (const path of [
      "worker-configuration.d.ts.bak",
      "worker-configuration.ts",
      "Worker-Configuration.d.ts",
      "worker-configuration.d.ts/",
      undefined,
      42,
    ]) {
      assert.equal(isProtectedPath(path), false, String(path));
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
    test(`blocks ${JSON.stringify(command)}`, () => {
      assert.equal(findWorkerConfigurationMutation(command), mutation);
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
    test(`allows ${JSON.stringify(command)}`, () => {
      assert.equal(findWorkerConfigurationMutation(command), undefined);
    });
  }
});

/** Regular expression tests while checking `command`. The tokenizer runs one per character. */
function regexTests(command: string): number {
  const spy = mock.method(RegExp.prototype, "test");
  try {
    findWorkerConfigurationMutation(command);
    return spy.mock.callCount();
  } finally {
    spy.mock.restore();
  }
}

describe("findWorkerConfigurationMutation work", () => {
  // OpenCode checks every shell command, and agents write files with large heredocs.
  const body = "const greeting = 'hello world'; // a line of generated code\n".repeat(4000);

  test("does not tokenize a large command that cannot name the file", () => {
    const command = `cat > src/greeting.ts <<'EOF'\n${body}EOF`;
    assert.ok(command.length > 200_000);
    const tests = regexTests(command);
    assert.ok(tests < 100, `${tests} regular expression tests`);
  });

  test("still checks a large command that names the file", () => {
    const command = `cat > apps/api/worker-configuration.d.ts <<'EOF'\n${body}EOF`;
    assert.equal(findWorkerConfigurationMutation(command), "output-redirection");
    const quoted = `cat > "worker-"configuration.d.ts <<'EOF'\n${body}EOF`;
    assert.equal(findWorkerConfigurationMutation(quoted), "output-redirection");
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
        assert.equal(name, "evaluate");
        evaluate = handler;
        return { dispose() {} };
      },
    },
  };
  await workerConfigurationGuard.setup(ctx as never);
  assert.ok(evaluate);
  return evaluate;
}

describe("worker configuration guard plugin", () => {
  test("denies edits and shell commands that change the file", async () => {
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
      assert.deepEqual(
        { effect: event.effect, blocked: event.message?.startsWith("BLOCKED:") },
        { effect: "deny", blocked: true },
        `${action} ${resource}`,
      );
    }
  });

  test("leaves other permissions alone", async () => {
    const evaluate = await evaluateHook();
    for (const [action, resource] of [
      ["edit", "src/index.ts"],
      ["shell", "cat worker-configuration.d.ts"],
      ["read", "worker-configuration.d.ts"],
    ]) {
      const event: Parameters<Evaluate>[0] = { action: action!, resources: [resource!] };
      evaluate(event);
      assert.equal(event.effect, undefined, `${action} ${resource}`);
    }
  });
});
