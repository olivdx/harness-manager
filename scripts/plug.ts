// pnpm plug:install | plug:uninstall
// Logic and tests: scripts/lib/plug-install.ts.
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runPlugCommand } from "./lib/plug-install.js";

const RUN_TIMEOUT_MS = 60_000;

const cmd = process.argv[2];
if (cmd !== "install" && cmd !== "uninstall") {
  console.error("usage: tsx scripts/plug.ts install | uninstall");
  process.exit(1);
}

const { HARNESS_KEY: _key, ...env } = process.env;

const code = await runPlugCommand(cmd, {
  platform: process.platform,
  home: os.homedir(),
  nodePath: process.execPath,
  bundlePath: resolve(dirname(fileURLToPath(import.meta.url)), "../packages/plug/dist/harness-mcp.mjs"),
  run: async (file, args) => {
    const r = spawnSync(file, args, { env, encoding: "utf8", timeout: RUN_TIMEOUT_MS, windowsHide: true, input: "" });
    return { code: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
  },
  runPowerShell: (script) =>
    new Promise((res) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
        stdio: "inherit",
      });
      child.on("error", (err) => {
        console.error(`could not run powershell.exe: ${err.message}`);
        res(1);
      });
      child.on("exit", (c) => res(c ?? 1));
    }),
  log: (m) => console.log(m),
  error: (m) => console.error(m),
});
process.exit(code);
