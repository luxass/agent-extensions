# Agent instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup commands, checks, package layout, and release guidance. Use those conventions instead of creating parallel tooling.

## Working safely

Inspect the working tree before changing files. Preserve existing work and keep edits within the requested scope. Do not overwrite unrelated changes or run automatic fixes across the repository.

Do not commit, push, publish, or create or edit a PR without explicit permission. A request for local changes is not permission to publish them.

## Dependencies

Use existing code, installed dependencies, and platform APIs first. Get explicit approval before adding, replacing, or upgrading a runtime, development, optional, or peer dependency. This includes edits to manifests, catalogs, and lockfiles.

Before asking for approval, name the dependency, explain why existing options are insufficient, and state its trade-offs. A feature request alone is not approval for dependency changes.

Run package installation commands through Socket Firewall, for example `sfw pnpm install --frozen-lockfile`. Installing already-declared dependencies is allowed when it preserves dependency choices and resolved versions. Do not bypass the firewall if it is unavailable.

## Validation

Write automated tests with Node's built-in test runner, using `node:test` and `node:assert/strict`. Follow [Tests](CONTRIBUTING.md#tests) for file locations and package setup. Do not add another test runner, assertion library, or test dependency without approval under the [dependency policy](#dependencies).

Test logic that runs without a host: parsing, formatting, state, and code driven through a small fake of the host API. Use `mock.timers` for code that waits. Rendering, commands, and model behavior still need manual testing in Pi and OpenCode. The maintainer does that testing.

Run the root lint, formatting, typecheck, and test commands documented in [Checks and fixes](CONTRIBUTING.md#checks-and-fixes). Keep lint, formatting, and tests as single root runs. Keep recursive package typechecking in the existing root command.

Report which checks passed and any remaining manual verification. Do not claim that automated checks prove behavior in the host.

## New extensions

Use the [new-extension skill](.agents/skills/new-extension/SKILL.md) when creating a Pi extension or OpenCode plugin. It owns the detailed bootstrap procedure, including manifests, documentation, banners, and Changesets.

In Pi, invoke it with a host, feature name, and description:

```text
/skill:new-extension pi bookmarks Save and restore useful points in a conversation.
```

In OpenCode, use the same skill and provide the same details.
