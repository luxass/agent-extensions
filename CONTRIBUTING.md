# Contributing

Use Node.js 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check
```

Agent-specific rules live in [AGENTS.md](AGENTS.md).

## Chart renderer

Before running individual checks or loading Pi Charts locally, run `pnpm build` from the repository root.
The first build initializes the [mpl](https://github.com/ivarvong/mpl) Git submodule at `vendor/mpl`.
It applies [local mpl patches](patches/mpl/README.md) to a temporary copy and runs the upstream build with the workspace TypeScript compiler.
It does not change the submodule or install dependencies in it.
Git ignores the generated files in `packages/pi/charts/src/vendor/mpl`. The npm package includes them.

After pulling a change to the pinned revision, run `git submodule update --init -- vendor/mpl` and rebuild.
To upgrade mpl, check out the desired commit in `vendor/mpl` and stage the submodule pointer with `git add vendor/mpl`.
Review changes to the upstream build scripts before updating their SHA-256 digests in `scripts/build-mpl.ts`. The release job runs those scripts with publishing permissions.
Remove patches that the new revision already includes.
Run `pnpm check` and inspect the packed charts package before committing. Do not stage the generated files.

## Checks and fixes

Run these commands from the repository root:

| Command          | Purpose                                                                        |
| ---------------- | ------------------------------------------------------------------------------ |
| `pnpm build`     | Build the chart renderer from the pinned mpl submodule.                        |
| `pnpm typecheck` | Check root tooling configs and every workspace package with TypeScript.        |
| `pnpm lint`      | Run type-aware Oxlint checks. Errors fail the command.                         |
| `pnpm lint:fix`  | Apply safe lint fixes, then report remaining issues.                           |
| `pnpm fmt`       | Format files and sort imports with Oxfmt.                                      |
| `pnpm fmt:check` | Check formatting without writing files.                                        |
| `pnpm test`      | Run every package's tests with Node's test runner.                             |
| `pnpm check`     | Build the renderer, then run lint, formatting checks, typechecking, and tests. |

CI runs the same root lint, formatting, typecheck, and test commands. Checks do not fix files automatically. Root lint and formatting cover the whole repository. Root typechecking checks tooling and runs `tsc` in every workspace package.

Each package exposes `typecheck`, `lint`, `lint:fix`, `fmt`, and `fmt:check`. Packages with tests also expose `test`. To work on one package, use a filter:

```sh
pnpm --filter @luxass/pi-btw typecheck
pnpm --filter @luxass/pi-voice lint
```

## Tests

Tests use Node's built-in test runner, with `node:test` and `node:assert/strict`. There is no other test framework. A package with tests has this setup:

- Tests live in `packages/<group>/<package>/test/` and are named `*.test.ts`. The manifest's `files` field keeps them out of the published package.
- `tsconfig.json` includes `test/**/*.ts`, so typechecking and type-aware lint cover the tests.
- `tsconfig.json` sets `"erasableSyntaxOnly": true`. Node runs tests with type stripping, which cannot run enums, namespaces, or constructor parameter properties. With this setting, `tsc` reports them before the tests fail.
- The package scripts include `"test": "node --test \"test/**/*.test.ts\""`.

Test logic that runs without a host: parsing, formatting, state, and code driven through a small fake of the host API. Use `mock.timers` from `node:test` for code that waits, so tests do not sleep. Rendering, commands, and model behavior still need manual testing. The maintainer tests extensions manually in Pi and OpenCode.

## Configuration ownership

- `tsconfig.base.json` owns shared compiler settings.
- Root `tsconfig.json` checks `*.config.ts` tooling files.
- Each package's `tsconfig.json` extends the base and includes `src/**/*.ts`, plus `test/**/*.ts` when the package has tests.
- `oxlint.config.ts` owns lint rules for the whole repository, including package-local commands.
- `oxfmt.config.ts` owns formatting and import sorting.
- `pnpm-workspace.yaml` catalogs pin shared dependency versions.

Oxlint uses type information but leaves compiler diagnostics to `tsc`. Rule severity lives in `oxlint.config.ts`: `error` fails the command, `warn` reports advice, and `off` disables the rule.

Packages ship TypeScript source. Only Pi Charts needs a build step for its bundled renderer. Shared compiler settings use `Preserve` modules, `Bundler` resolution, explicit Node types, and the ES2023 standard library.

Keep the shared compiler checks enabled. Add package-specific settings only when the host or the test runner requires them, such as `erasableSyntaxOnly` for a package with tests. Keep lint suppressions local and explain why they are necessary. Unused suppressions fail checks.

## Adding a plugin

Put Pi extensions in `packages/pi/<feature>` and OpenCode plugins in `packages/opencode/<feature>`. Put host-independent libraries in `packages/shared/<library>`. Keep the host prefix in published names, such as `@luxass/pi-btw` and `@luxass/opencode-voice`.

Each package has its own manifest, source entry point, compiler configuration, README, and MIT license.

Keep host APIs and entry points in separate packages. Pi packages declare entry points under `pi.extensions`. OpenCode packages declare their entry points through `exports`. Follow the matching sibling package and the current host API.

Use the shared compiler and tooling configuration. Limit published files to source and package documentation. Keep README structure consistent: a short introduction, `Install`, and `Use`.

Add the package to the root README, register its banner in the cover generator, and add a Changeset. Declare shared runtime packages as dependencies. Publish them before or with the packages that use them.

The [new-extension skill](.agents/skills/new-extension/SKILL.md) contains the detailed bootstrap procedure for either host. [AGENTS.md](AGENTS.md#new-extensions) explains how to invoke it.

## Releases

Use a Changeset to describe user-facing package changes and select the version bump. The configuration lives in `.changeset/config.json`.

The release workflow on `main` creates or updates a version PR, then publishes packages after the version changes merge. Generated changelogs and version updates belong to that workflow. See [.github/workflows/release.yaml](.github/workflows/release.yaml) for the release jobs.
