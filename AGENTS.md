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

Use Vitest’s `it` and `it.each` for test cases and `expect` for assertions. Follow [Tests](CONTRIBUTING.md#tests) for package setup, fake timers, and snapshot updates. The [dependency policy](#dependencies) also applies to test dependencies.

Prefer unit tests and focused UI fakes. For Pi commands, extension hooks, or tool calls that need a real session, use [@luxass/pi-test-utils](packages/shared/pi-test-utils/README.md). Script model replies instead of using live providers.

For Pi keyboard input, layout, streaming, or other behavior that needs a real terminal, use the [local provider and Rex workflow](scripts/pi-live/README.md) as needed. Drive only the new pane and close it after checking the result. Keep handlers, fixtures, and captures under the ignored `.pi-live/` directory. Ask before contacting a real provider. Leave OpenCode terminal checks to the maintainer.

Run the root lint, formatting, typecheck, and test commands documented in [Checks and fixes](CONTRIBUTING.md#checks-and-fixes). Keep lint, formatting, and tests as single root runs. Keep recursive package typechecking in the existing root command.

Report which checks passed and any remaining manual verification. Do not claim that automated checks prove behavior in the host.

## New extensions

Use the [new-extension skill](.agents/skills/new-extension/SKILL.md) when creating a Pi extension or OpenCode plugin. It owns the detailed bootstrap procedure, including manifests, documentation, banners, and Changesets.

In Pi, invoke it with a host, feature name, and description:

```text
/skill:new-extension pi bookmarks Save and restore useful points in a conversation.
```

In OpenCode, use the same skill and provide the same details.
