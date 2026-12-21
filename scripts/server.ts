// pnpm server:install | server:uninstall | server:restart | server:status
// Logic and tests: scripts/lib/server-task.ts.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HEALTH_URL, runServerCommand, type ServerCommand } from "./lib/server-task.js";

const cmd = process.argv[2];
if (cmd !== "install" && cmd !== "uninstall" && cmd !== "restart" && cmd !== "status") {
  console.error("usage: tsx scripts/server.ts install | uninstall | restart | status");
  process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundlePath = resolve(root, "packages/server/dist/harness-server.mjs");
const logPath = resolve(root, "logs/harness-server.log");

const code = await runServerCommand(cmd as ServerCommand, {
  platform: process.platform,
  runPowerShell: (script) =>
    new Promise((res) => {
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
        { stdio: "inherit" },
      );
      child.on("error", (err) => {
        console.error(`could not run powershell.exe: ${err.message}`);
        res(1);
      });
      child.on("exit", (c) => res(c ?? 1));
    }),
  fetchHealth: async () => {
    const r = await fetch(`${HEALTH_URL}/health`, { signal: AbortSignal.timeout(3000) });
    return r.json();
  },
  log: (m) => console.log(m),
  error: (m) => console.error(m),
  paths: {
    nodePath: process.execPath,
    bundlePath,
    vbsPath: resolve(root, "scripts/server/harness-server.vbs"),
    logPath,
    bundleExists: existsSync(bundlePath),
  },
});
process.exit(code);
