import { defineConfig } from "oxlint";

export default defineConfig({
  // Leave the mpl submodule and its generated browser distribution untouched.
  ignorePatterns: ["vendor/mpl/**", "packages/pi/charts/src/vendor/mpl/**"],
  options: {
    typeAware: true,
    typeCheck: false,
    reportUnusedDisableDirectives: "error",
  },
  plugins: ["unicorn", "typescript", "oxc"],
  categories: {
    correctness: "error",
    perf: "error",
    suspicious: "error",
    pedantic: "off",
  },
  rules: {
    "eslint/no-await-in-loop": "off",
    "no-console": ["error", { allow: ["error"] }],
    "no-shadow": "off",
    "eslint/eqeqeq": ["error", "always", { null: "ignore" }],
    "typescript/consistent-type-imports": "error",
    "typescript/no-explicit-any": "error",
    // node:test runs describe and test calls without awaiting them, so their promises can float.
    "typescript/no-floating-promises": [
      "error",
      {
        allowForKnownSafeCalls: [
          { from: "package", package: "node:test", name: ["describe", "it", "suite", "test"] },
        ],
      },
    ],
    "typescript/no-misused-promises": "error",
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/no-unsafe-assignment": "error",
    "typescript/no-unsafe-argument": "error",
    "typescript/no-unsafe-call": "error",
    "typescript/no-unsafe-member-access": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/no-unnecessary-boolean-literal-compare": "off",
    "typescript/prefer-readonly-parameter-types": "off",
    "typescript/no-unsafe-type-assertion": "off",
    curly: "off",
    "max-lines-per-function": "off",
  },
});
