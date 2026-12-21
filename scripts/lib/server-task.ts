// Windows autostart for the host server: a Scheduled Task that launches harness-server.vbs at
// logon. This file only builds PowerShell text and decides exit codes; scripts/server.ts runs it.
// Tests never execute PowerShell.

export const TASK_NAME = "HarnessServer";
export const HEALTH_URL = "http://127.0.0.1:4000";

export interface InstallOptions {
  nodePath: string;
  bundlePath: string;
  vbsPath: string;
  logPath: string;
}

/** A PowerShell single-quoted string body: single quotes are doubled. */
function sq(s: string): string {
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
    `$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '${sq(argument)}'`,
    "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
    "$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew",
    "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited",
    `Register-ScheduledTask -TaskName ${TASK_NAME} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null`,
    `Start-ScheduledTask -TaskName ${TASK_NAME}`,
  ].join("\n");
}

/**
 * Stopping the task may leave wscript's node child running; it would keep port 4000 and make the
 * restarted task loop on EADDRINUSE. Stop only node.exe processes whose command line holds the
 * bundle path. Never by image name alone.
 */
function stopTaskAndOrphans(bundlePath: string): string[] {
  return [
    `Stop-ScheduledTask -TaskName ${TASK_NAME} -ErrorAction SilentlyContinue`,
    `Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*${likeEscape(bundlePath)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
  ];
}

export function uninstallScript(o: { bundlePath: string }): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...stopTaskAndOrphans(o.bundlePath),
    `Unregister-ScheduledTask -TaskName ${TASK_NAME} -Confirm:$false`,
  ].join("\n");
}

export function restartScript(o: { bundlePath: string }): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...stopTaskAndOrphans(o.bundlePath),
    `Start-ScheduledTask -TaskName ${TASK_NAME}`,
  ].join("\n");
}

export interface ServerCommandDeps {
  platform: NodeJS.Platform;
  /** Runs `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>`; resolves the exit code. */
  runPowerShell(script: string): Promise<number>;
  fetchHealth(): Promise<unknown>;
  log(message: string): void;
  error(message: string): void;
  paths: InstallOptions & { bundleExists: boolean };
}

export type ServerCommand = "install" | "uninstall" | "restart" | "status";

export async function runServerCommand(cmd: ServerCommand, deps: ServerCommandDeps): Promise<number> {
  if (cmd === "status") {
    try {
      deps.log(JSON.stringify(await deps.fetchHealth()));
      return 0;
    } catch {
      deps.error(`harness-server is not reachable at ${HEALTH_URL}`);
      return 1;
    }
  }
  if (deps.platform !== "win32") {
    deps.error(`server:${cmd} is Windows-only; run "pnpm server" in a terminal instead`);
    return 1;
  }
  const { nodePath, bundlePath, vbsPath, logPath, bundleExists } = deps.paths;
  if (cmd === "install") {
    if (!bundleExists) {
      deps.error('run "pnpm install" first (it builds packages/server/dist/harness-server.mjs)');
      return 1;
    }
    return deps.runPowerShell(installScript({ nodePath, bundlePath, vbsPath, logPath }));
  }
  return deps.runPowerShell(cmd === "restart" ? restartScript({ bundlePath }) : uninstallScript({ bundlePath }));
}
