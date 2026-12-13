# Temporary mpl fixes

The charts build applies these patches to a temporary copy of the pinned `vendor/mpl` source. It applies the files in name order with `git apply`. The submodule stays clean. If a patch fails, the build stops before it replaces the previous renderer.

| Patch                          | Reproduction                                                                                       | Regression tests in `packages/pi/charts/test` |
| ------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `0001-uniform-colorbar.patch`  | Add a colorbar to an image with one constant value and run `tight_layout`.                         | `colorbar.test.ts`                            |
| `0002-fill-between-gaps.patch` | Fill an area across a missing value. The polygon contains a nonfinite coordinate instead of a gap. | `area-gaps.test.ts`                           |

## Moving a fix upstream

Keep each patch independent and use paths relative to the mpl repository root. Apply the patch to a separate mpl checkout and add a test there before proposing the fix upstream. Do not edit the generated JavaScript in Pi Charts.

When a new submodule revision includes a fix, remove its patch and update this table. Keep the chart regression test. Run `pnpm check` from the workspace root to rebuild and test the new revision.
