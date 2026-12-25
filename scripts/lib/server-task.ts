// Windows autostart for the host server: a Scheduled Task that launches harness-server.vbs at
// logon. This file only builds PowerShell text and decides exit codes; scripts/server.ts runs it.
// Tests never execute PowerShell.

export const TASK_NAME = "HarnessServer";
export const DEFAULT_PORT = 4000;

/** Where the server answers /health: loopback only, on the port the server itself uses. */
export function healthUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * The server's own rule for HARNESS_SERVER_PORT (packages/server/src/index.ts portFromEnv), so install,
 * restart and status look at the port the server really listens on. Throws with the same message.
 */
export function portFromEnv(raw: string | undefined): number {
  const v = raw?.trim();
  if (!v) return DEFAULT_PORT;
  if (!/^\d+$/.test(v) || Number(v) > 65535) {
    throw new Error(`HARNESS_SERVER_PORT must be a port number (0-65535), got "${v}"`);
  }
  return Number(v);
}

export const HEALTH_WAIT_MS = 15_000;
export const HEALTH_POLL_MS = 500;

export interface InstallOptions {
  nodePath: string;
  bundlePath: string;
  vbsPath: string;
  logPath: string;
}

/** A PowerShell single-quoted string body: single quotes are doubled. */
export function sq(s: string): string {
  return s.replace(/'/g, "''");
}

/** The same, for use in a -like pattern: wildcard characters are backtick-escaped too. */
function likeEscape(s: string): string {
  return sq(s).replace(/[[\]*?`]/g, (c) => `\`${c}`);
}

export function installScript(o: InstallOptions): string {
  const argument = `"${o.vbsPath}" "${o.nodePath}" "${o.bundlePath}" "${o.logPath}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    // A running server (or a launcher loop) from an earlier install would keep the port; the task may not exist yet.
    ...stopTaskAndOrphans(o),
    `$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '${sq(argument)}'`,
    "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
    "$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -Priority 4",
    "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited",
    `Register-ScheduledTask -TaskName ${TASK_NAME} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null`,
    `Start-ScheduledTask -TaskName ${TASK_NAME}`,
  ].join("\n");
}

/**
 * Stops the task, then the launcher loop and the server it started. The task's own stop may leave
 * wscript's node child running (it would keep the port), and a surviving wscript loop would start node
 * again 60 s later: so wscript.exe processes whose command line holds the VBS path go first, then
 * node.exe processes whose command line holds the bundle path. Never by image name alone. Each stop
 * tolerates a process that is already gone, and waits for the exit so the port is free afterwards.
 * Everything here tolerates a task that does not exist (install runs it first).
 */
function stopTaskAndOrphans(o: { bundlePath: string; vbsPath: string }): string[] {
  const kill = (image: string, path: string, v: string): string[] => [
    `$${v} = @(Get-CimInstance Win32_Process -Filter "Name = '${image}'" | Where-Object { $_.CommandLine -like '*${likeEscape(path)}*' } | ForEach-Object { $_.ProcessId })`,
    `if ($${v}.Count -gt 0) { Stop-Process -Id $${v} -Force -ErrorAction SilentlyContinue; Wait-Process -Id $${v} -Timeout 10 -ErrorAction SilentlyContinue }`,
  ];
  return [
    `Stop-ScheduledTask -TaskName ${TASK_NAME} -ErrorAction SilentlyContinue`,
    ...kill("wscript.exe", o.vbsPath, "launchers"),
    ...kill("node.exe", o.bundlePath, "servers"),
  ];
}

export function uninstallScript(o: { bundlePath: string; vbsPath: string }): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...stopTaskAndOrphans(o),
    `Unregister-ScheduledTask -TaskName ${TASK_NAME} -Confirm:$false`,
  ].join("\n");
}

export function restartScript(o: { bundlePath: string; vbsPath: string }): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...stopTaskAndOrphans(o),
    `Start-ScheduledTask -TaskName ${TASK_NAME}`,
  ].join("\n");
}

export interface ServerCommandDeps {
  platform: NodeJS.Platform;
  /** Runs `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>`; resolves the exit code. */
  runPowerShell(script: string): Promise<number>;
  fetchHealth(): Promise<unknown>;
  /** e.g. `http://127.0.0.1:4000`, built from the port the server uses (see `healthUrl`). */
  healthUrl: string;
  /** Injectable so tests do not wait; defaults to a real timer / clock. */
  sleep?(ms: number): Promise<void>;
  now?(): number;
  log(message: string): void;
  error(message: string): void;
  paths: InstallOptions & { bundleExists: boolean };
}

export type ServerCommand = "install" | "uninstall" | "restart" | "status";

/** Polls /health until it answers or `HEALTH_WAIT_MS` have passed. */
async function waitForServer(d: ServerCommandDeps): Promise<boolean> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? Date.now;
  const deadline = now() + HEALTH_WAIT_MS;
  for (;;) {
    try {
      await d.fetchHealth();
      return true;
    } catch {
      // not up yet
    }
    if (now() >= deadline) return false;
    await sleep(HEALTH_POLL_MS);
  }
}

export async function runServerCommand(cmd: ServerCommand, deps: ServerCommandDeps): Promise<number> {
  if (cmd === "status") {
    try {
      deps.log(JSON.stringify(await deps.fetchHealth()));
      return 0;
    } catch {
      deps.error(`harness-server is not reachable at ${deps.healthUrl}`);
      return 1;
    }
  }
  if (deps.platform !== "win32") {
    deps.error(`server:${cmd} is Windows-only; run "pnpm server" in a terminal instead`);
    return 1;
  }
  const { nodePath, bundlePath, vbsPath, logPath, bundleExists } = deps.paths;
  if (cmd === "install" && !bundleExists) {
    deps.error('run "pnpm install" first (it builds packages/server/dist/harness-server.mjs)');
    return 1;
  }
  const script =
    cmd === "install"
      ? installScript({ nodePath, bundlePath, vbsPath, logPath })
      : cmd === "restart"
        ? restartScript({ bundlePath, vbsPath })
        : uninstallScript({ bundlePath, vbsPath });
  const code = await deps.runPowerShell(script);
  if (code !== 0 || cmd === "uninstall") return code;
  if (await waitForServer(deps)) {
    deps.log(`harness server is running at ${deps.healthUrl} (MCP at ${deps.healthUrl}/mcp)`);
    return 0;
  }
  deps.error("harness server did not come up within 15 s; see logs/harness-server.log");
  return 1;
}
