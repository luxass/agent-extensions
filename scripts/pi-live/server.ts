import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , extension, handler] = process.argv;
if (!extension || !handler) throw new Error("Use scripts/pi-live/launch.ts to start a check");
const home = mkdtempSync(join(tmpdir(), "pi-live-"));
process.env.HOME = home;
process.chdir(home);

const apiKey = randomUUID();
const server = createServer();
try {
  const { default: respond } = (await import(pathToFileURL(handler).href)) as {
    default: RequestListener;
  };
  if (typeof respond !== "function") throw new Error("Expected a default HTTP handler");
  server.on("request", (request, response) => {
    if (
      request.method !== "POST" ||
      request.url !== "/v1/chat/completions" ||
      request.headers.authorization !== `Bearer ${apiKey}`
    ) {
      response.writeHead(404).end();
      return;
    }
    void Promise.resolve()
      .then(() => respond(request, response))
      .catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local provider port");
  const local = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    apiKey,
    models: [{ id: "scripted" }],
  };
  writeFileSync(join(home, "models.json"), JSON.stringify({ providers: { local } }));
  const pi = spawn(
    "pi",
    [
      "--agent-dir",
      home,
      "--model",
      "local/scripted",
      "--offline",
      "--no-session",
      "--no-approve",
      "--no-context-files",
      "--no-skills",
      "--no-prompt-templates",
      "--no-extensions",
      "--no-mcp",
      "--no-builtin-tools",
      "-e",
      extension,
    ],
    { stdio: "inherit" },
  );
  // Terminal interrupts also reach Pi, which handles them as interactive input.
  process.on("SIGINT", () => {});
  process.on("SIGHUP", () => pi.kill());
  process.on("SIGTERM", () => pi.kill());
  await once(pi, "exit");
  process.exitCode = pi.exitCode ?? 1;
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(home, { recursive: true, force: true });
}
