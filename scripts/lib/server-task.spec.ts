import { describe, expect, it, vi } from "vitest";
import {
  TASK_NAME,
  installScript,
  restartScript,
  runServerCommand,
  uninstallScript,
  type ServerCommandDeps,
} from "./server-task.js";

const paths = {
  nodePath: "C:\\Program Files\\nodejs\\node.exe",
  bundlePath: "D:\\harness-manager\\packages\\server\\dist\\harness-server.mjs",
  vbsPath: "D:\\harness-manager\\scripts\\server\\harness-server.vbs",
  logPath: "D:\\harness-manager\\logs\\harness-server.log",
};

describe("installScript", () => {
  const s = installScript(paths);
  it("registers the logon task with restart-on-failure", () => {
    expect(TASK_NAME).toBe("HarnessServer");
    expect(s).toContain("-TaskName HarnessServer");
    expect(s).toContain("wscript.exe");
    expect(s).toContain("-AtLogOn -User $env:USERNAME");
    expect(s).toContain("-RestartCount 999");
    expect(s).toContain("-RestartInterval (New-TimeSpan -Minutes 1)");
    expect(s).toContain("-ExecutionTimeLimit (New-TimeSpan -Seconds 0)");
    expect(s).toContain("-MultipleInstances IgnoreNew");
    expect(s).toContain("Register-ScheduledTask");
    expect(s).toContain("-Force");
    expect(s).toContain("Start-ScheduledTask -TaskName HarnessServer");
  });
  it("quotes the vbs, node, bundle and log paths", () => {
    const arg = `'"${paths.vbsPath}" "${paths.nodePath}" "${paths.bundlePath}" "${paths.logPath}"'`;
    expect(s).toContain(`-Argument ${arg}`);
  });
  it("doubles single quotes in paths", () => {
    const t = installScript({ ...paths, logPath: "C:\\Users\\O'Brien x\\h.log" });
    expect(t).toContain(`"C:\\Users\\O''Brien x\\h.log"`);
    expect(t).not.toMatch(/O'Brien/);
  });
});

describe("restart/uninstall scripts", () => {
  const o = { bundlePath: paths.bundlePath };
  for (const [name, script] of [
    ["restart", restartScript(o)],
    ["uninstall", uninstallScript(o)],
  ] as const) {
    it(`${name} stops the task and then orphans matching the bundle path only`, () => {
      expect(script).toContain("Stop-ScheduledTask -TaskName HarnessServer");
      expect(script).toContain("Get-CimInstance Win32_Process");
      expect(script).toContain("$_.CommandLine -like");
      expect(script).toContain(paths.bundlePath);
      expect(script).toContain("Stop-Process -Id");
      expect(script).not.toMatch(/taskkill|-Name node|\/IM/i);
      expect(script.indexOf("Stop-ScheduledTask")).toBeLessThan(script.indexOf("Stop-Process"));
    });
  }
  it("restart starts the task again; uninstall unregisters it", () => {
    expect(restartScript(o)).toContain("Start-ScheduledTask -TaskName HarnessServer");
    expect(uninstallScript(o)).toContain("Unregister-ScheduledTask -TaskName HarnessServer -Confirm:$false");
    expect(uninstallScript(o)).not.toContain("Start-ScheduledTask");
  });
  it("escapes quotes and wildcard characters in the bundle path", () => {
    const s = restartScript({ bundlePath: "C:\\a'b[1]\\x.mjs" });
    expect(s).toContain("a''b`[1`]");
  });
});

function deps(over: Partial<ServerCommandDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d: ServerCommandDeps = {
    platform: "win32",
    runPowerShell: vi.fn(async () => 0),
    fetchHealth: vi.fn(async () => ({ ok: true, db: true })),
    log: (m) => out.push(m),
    error: (m) => err.push(m),
    paths: { ...paths, bundleExists: true },
    ...over,
  };
  return { d, out, err };
}

describe("runServerCommand", () => {
  for (const cmd of ["install", "uninstall", "restart"] as const) {
    it(`${cmd} on linux is refused and runs nothing`, async () => {
      const { d, err } = deps({ platform: "linux" });
      expect(await runServerCommand(cmd, d)).toBe(1);
      expect(err.join("\n")).toContain(`server:${cmd} is Windows-only; run "pnpm server" in a terminal instead`);
      expect(d.runPowerShell).not.toHaveBeenCalled();
    });
  }
  it("install with a missing bundle fails", async () => {
    const { d, err } = deps({ paths: { ...paths, bundleExists: false } });
    expect(await runServerCommand("install", d)).toBe(1);
    expect(err.join("\n")).toContain('run "pnpm install" first (it builds packages/server/dist/harness-server.mjs)');
    expect(d.runPowerShell).not.toHaveBeenCalled();
  });
  it("install on win32 runs the install script", async () => {
    const { d } = deps();
    expect(await runServerCommand("install", d)).toBe(0);
    expect(d.runPowerShell).toHaveBeenCalledWith(installScript(paths));
  });
  it("restart/uninstall pass the exit code through", async () => {
    const { d } = deps({ runPowerShell: vi.fn(async () => 3) });
    expect(await runServerCommand("restart", d)).toBe(3);
  });
  it("status prints the health JSON", async () => {
    const { d, out } = deps();
    expect(await runServerCommand("status", d)).toBe(0);
    expect(out.join("\n")).toContain('{"ok":true,"db":true}');
  });
  it("status unreachable", async () => {
    const { d, err } = deps({ fetchHealth: vi.fn(async () => { throw new Error("ECONNREFUSED"); }) });
    expect(await runServerCommand("status", d)).toBe(1);
    expect(err.join("\n")).toContain("harness-server is not reachable at http://127.0.0.1:4000");
  });
});
