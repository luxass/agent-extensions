import { defineConfig } from "oxfmt";

export default defineConfig({
  // Leave the mpl submodule and its generated browser distribution untouched.
  ignorePatterns: ["vendor/mpl/**", "packages/pi/charts/src/vendor/mpl/**"],
  singleQuote: false,
  semi: true,
  sortPackageJson: true,
  sortImports: {
    groups: [
      ["type-import"],
      ["type-builtin", "value-builtin"],
      ["type-external", "value-external", "type-internal", "value-internal"],
      ["type-parent", "type-sibling", "type-index", "value-parent", "value-sibling", "value-index"],
      ["unknown"],
    ],
    newlinesBetween: true,
    order: "asc",
  },
});
