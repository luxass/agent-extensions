import { describe, expect, it, vi } from "vitest";

import workerConfigurationGuard, {
  findWorkerConfigurationMutation,
  isProtectedPath,
  type WorkerConfigurationMutation,
} from "../src/worker-configuration-guard.ts";

describe("isProtectedPath", () => {
  it("matches the exact filename with directories, OpenCode's @ prefix or backslashes", () => {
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
  it.each<[string, WorkerConfigurationMutation]>([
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
    ['rm "worker-configuration.d.ts"', "direct-file-command"],
    ["rm 'apps/api/worker-configuration.d.ts'", "direct-file-command"],
    ['rm "worker-"configuration.d.ts', "direct-file-command"],
    ["rm worker'-config'uration.d.ts", "direct-file-command"],
    ["rm worker-configuration.d\\.ts", "direct-file-command"],
    ["rm \\w\\o\\r\\k\\e\\r-configuration.d.ts", "direct-file-command"],
    ['echo x > "worker-configuration".d."ts"', "output-redirection"],
    ["cp a.d.ts apps\\\\api\\\\worker-configuration.d.ts", "copy-destination"],
    ['dd if=a of="worker-configuration.d.ts"', "direct-file-command"],
  ])("blocks %j as %s", (command, mutation) => {
    expect(findWorkerConfigurationMutation(command)).toBe(mutation);
  });

  it.each([
    "grep -n Env apps/api/worker-configuration.d.ts",
    "wrangler types",
    "cp worker-configuration.d.ts /tmp/backup.d.ts",
    "sed -n 1,20p worker-configuration.d.ts",
    "rm Worker-Configuration.d.ts",
    "rm worker-configuration.d.ts.bak",
    "echo worker-configuration.d.ts > notes.txt",
    "rm 'worker configuration.d.ts'",
    "",
  ])("allows %j", (command) => {
    expect(findWorkerConfigurationMutation(command)).toBeUndefined();
  });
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
    for (const path of ["apps/api/worker-configuration.d.ts", '"worker-"configuration.d.ts']) {
      const command = `cat > ${path} <<'EOF'\n${body}EOF`;
      expect(findWorkerConfigurationMutation(command), path).toBe("output-redirection");
    }
  });
});

interface Permission {
  action: string;
  resources: string[];
  effect?: string;
  message?: string;
}

it("the worker configuration guard denies only edits and shell commands that change the file", async () => {
  const hook = vi.fn(async (_name: string, _handler: (event: Permission) => void) => ({
    dispose() {},
  }));
  await workerConfigurationGuard.setup({ permission: { hook } } as never);
  expect(hook).toHaveBeenCalledExactlyOnceWith("evaluate", expect.any(Function));
  const [, evaluate] = hook.mock.calls[0]!;

  for (const [action, resource] of [
    ["edit", "apps/api/worker-configuration.d.ts"],
    ["shell", "rm worker-configuration.d.ts"],
  ] as const) {
    const event: Permission = { action, resources: ["src/index.ts", resource] };
    evaluate(event);
    expect(event.effect, resource).toBe("deny");
    expect(event.message, resource).toMatch(/^BLOCKED:/);
  }

  for (const [action, resource] of [
    ["edit", "src/index.ts"],
    ["shell", "cat worker-configuration.d.ts"],
    ["read", "worker-configuration.d.ts"],
  ] as const) {
    const event: Permission = { action, resources: [resource] };
    evaluate(event);
    expect(event.effect, `${action} ${resource}`).toBeUndefined();
  }
});
