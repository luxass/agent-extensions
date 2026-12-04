/**
 * Entry point of the session-search index worker.
 *
 * Node refuses to strip TypeScript types from files under node_modules, which
 * is where pi installs packages. This loader strips the types of this
 * package's own .ts files itself, then starts index-worker.ts. The hooks only
 * apply inside the worker thread and only to files in this package.
 */

import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";

const packageDirectoryUrl = new URL("./", import.meta.url).href;

// The type stripping API is experimental in Node 24 and warns once. The
// warning would only land in the captured worker stderr, so silence it here.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...rest) => {
  const message = typeof warning === "string" ? warning : warning?.message;
  if (typeof message === "string" && message.includes("stripTypeScriptTypes")) {
    return;
  }
  emitWarning(warning, ...rest);
};

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith(packageDirectoryUrl) && url.endsWith(".ts")) {
      const source = readFileSync(new URL(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

await import("./index-worker.ts");
