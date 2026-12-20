import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import gitInterceptor from "../src/git-interceptor.ts";

// Pass command strings to the real extension handler. Never execute them.
function intercept(command: string, toolName = "bash") {
  type Handler = (event: object) => { block: boolean; reason: string } | undefined;
  const handlers = new Map<string, Handler>();
  const host = { on: (name: string, handler: Handler) => handlers.set(name, handler) };
  gitInterceptor(host as unknown as ExtensionAPI);

  const input = { command };
  const result = handlers.get("tool_call")!({ type: "tool_call", toolName, input });
  return { command: input.command, result };
}

const editor = "GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true GIT_MERGE_AUTOEDIT=no ";

for (const command of [
  "git status",
  "git config --get commit.gpgsign",
  "git -C 'my repo' log --grep='--no-verify'",
  "git log -n 1",
  "git show HEAD -- --no-verify",
  "ls .git",
  "git branch --list",
  "ag -- '--no-gpg-sign' docs",
  "git commit-graph verify",
  "echo 'git commit --no-verify'",
  "rg -- '--no-verify' git-interceptor.ts",
  "rg -- '--no-gpg-sign' README.md",
  "rg 'commit.gpgsign false' docs",
  "echo example # git commit --no-verify",
  "echo 'git commit'; git status",
]) {
  test(`leaves ${command} unchanged`, () => {
    assert.deepEqual(intercept(command), { command, result: undefined });
  });
}

test("does not interpret other tools as shell commands", () => {
  const command = "git commit --no-verify";

  assert.deepEqual(intercept(command, "read"), { command, result: undefined });
});

test("sets editor defaults for the Git process, not its neighbors", () => {
  const command = "git status && git -C 'my repo' rebase --continue; node check.js";

  const result = intercept(command);

  assert.equal(
    result.command,
    `git status && ${editor}git -C 'my repo' rebase --continue; node check.js`,
  );
});

test("respects both command boundaries and quoted shell punctuation", () => {
  const first = `git commit -m 'docs: explain --no-verify; git rebase && more'`;
  const second = `/usr/bin/git tag -a v1 -m 'explain --no-gpg-sign'`;

  const result = intercept(`${first}\n${second}`);

  assert.equal(result.result, undefined);
  assert.equal(result.command, `${editor}${first}\n${editor}${second}`);
});

test("treats a literal option used as a message as data", () => {
  const command = "git commit -m '--no-verify'";

  assert.deepEqual(intercept(command), { command: editor + command, result: undefined });
});

test("does not partially rewrite a blocked compound command", () => {
  const command = "git rebase --continue && git push --no-verify";

  const result = intercept(command);

  assert.equal(result.result?.block, true);
  assert.equal(result.command, command);
});

test("preserves arguments and assignments around a command wrapper", () => {
  const result = intercept("CI=1 command git -c color.ui=false merge topic");

  assert.equal(result.command, `CI=1 ${editor}command git -c color.ui=false merge topic`);
});

test("keeps editor defaults inside shell conditionals", () => {
  const result = intercept("if git status; then git branch --edit-description; fi");

  assert.equal(result.command, `if git status; then ${editor}git branch --edit-description; fi`);
});

test("does not rewrite a heredoc body as a shell command", () => {
  const command = "cat <<'EOF'\ngit rebase --continue\nEOF";

  assert.equal(intercept(command).command, command);
});

for (const command of [
  "git commit --no-verify",
  "git commit -n -m example",
  "git commit --no-verify>output",
  "git commit --no-verify && git status",
  "git -C app commit -m ok --no-verify",
  "git commit -m '--no-verify' --no-verify",
  "git status && env CI=1 /usr/bin/git push --no-verify",
  "git commit \\\n  '--no-verify'",
  "bash -c 'git commit --no-verify'",
  'echo "$(git commit --no-verify)"',
]) {
  test(`protects hooks in ${command}`, () => {
    const { result } = intercept(command);

    assert.equal(result?.block, true);
    assert.match(result.reason, /hooks/i);
  });
}

for (const command of [
  "git commit --no-gpg-sign",
  "git -c 'commit.gpgSign=false' commit -m example",
  "git -C app -c commit.gpgsign=off rebase --continue",
  "git config --global commit.gpgsign 0",
  "git config set commit.gpgsign no",
  "git config unset commit.gpgsign",
  "git config --unset-all commit.gpgsign",
  `GIT_CONFIG_PARAMETERS="'commit.gpgsign'='false'" git commit`,
  "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false git commit",
  "export GIT_CONFIG_KEY_1='commit.gpgsign'; export GIT_CONFIG_VALUE_1=off; git commit",
  "git status | git commit --no-gpg-sign",
]) {
  test(`preserves signing in ${command}`, () => {
    const { result } = intercept(command);

    assert.equal(result?.block, true);
    assert.match(result.reason, /signing/i);
  });
}
