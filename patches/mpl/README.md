# Temporary mpl fixes

The charts build applies these patches to a temporary copy of the pinned `vendor/mpl` source. It applies the files in name order with `git apply`. The submodule stays clean. If a patch fails, the build stops before it replaces the previous renderer.

| Patch                          | Upstream PR                                      | Fix                                                                          | Regression tests in `packages/pi/charts/test` |
| ------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------- | --------------------------------------------- |
| `0001-uniform-colorbar.patch`  | [#122](https://github.com/ivarvong/mpl/pull/122) | Expand equal linear limits and update scatter colors when adding a colorbar. | `colorbar.test.ts`                            |
| `0002-fill-between-gaps.patch` | [#123](https://github.com/ivarvong/mpl/pull/123) | Leave gaps at nonfinite samples and break paths at invalid crossings.        | `area-gaps.test.ts`                           |

## Moving a fix upstream

Keep each patch independent. Copy only the `src/` changes from the upstream PR, not the reference fixtures. Use two lines of diff context (`git diff -U2`) so the nearby imports in `src/api.ts` do not overlap. Do not edit the generated JavaScript in Pi Charts.

When a new submodule revision includes a fix, remove its patch and update this table. Keep the chart regression test. Run `pnpm check` from the workspace root to rebuild and test the new revision.
