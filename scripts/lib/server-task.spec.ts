import { describe, expect, it, vi } from "vitest";
import {
  TASK_NAME,
  healthUrl,
  installScript,
  portFromEnv,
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
    expect(s).toContain("-Priority 4");
    expect(s).toContain("Register-ScheduledTask");
    expect(s).toContain("-Force");
    expect(s).toContain("Start-ScheduledTask -TaskName HarnessServer");
  });
  it("stops an earlier task, launcher and server before registering (the task may not exist yet)", () => {
    expect(s.indexOf("Stop-ScheduledTask -TaskName HarnessServer -ErrorAction SilentlyContinue")).toBeGreaterThan(-1);
    expect(s.indexOf("Stop-Process")).toBeLessThan(s.indexOf("Register-ScheduledTask"));
    expect(s.indexOf("Stop-ScheduledTask")).toBeLessThan(s.indexOf("Register-ScheduledTask"));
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
  const o = { bundlePath: paths.bundlePath, vbsPath: paths.vbsPath };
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
    it(`${name} stops the wscript launcher (by the vbs path) before the node orphans, and waits for them`, () => {
      const wscript = script.indexOf("Name = 'wscript.exe'");
      const node = script.indexOf("Name = 'node.exe'");
      expect(wscript).toBeGreaterThan(-1);
      expect(wscript).toBeLessThan(node);
      expect(script).toContain(paths.vbsPath);
      expect(script).toContain("Stop-Process -Id $launchers -Force -ErrorAction SilentlyContinue");
      expect(script).toContain("Stop-Process -Id $servers -Force -ErrorAction SilentlyContinue");
      expect(script).toContain("Wait-Process -Id $servers -Timeout 10 -ErrorAction SilentlyContinue");
      expect(script.indexOf("Stop-Process -Id $launchers")).toBeLessThan(node);
    });
  }
  it("restart starts the task again; uninstall unregisters it", () => {
    expect(restartScript(o)).toContain("Start-ScheduledTask -TaskName HarnessServer");
    expect(uninstallScript(o)).toContain("Unregister-ScheduledTask -TaskName HarnessServer -Confirm:$false");
    expect(uninstallScript(o)).not.toContain("Start-ScheduledTask");
  });
  it("escapes quotes and wildcard characters in the bundle path", () => {
    const s = restartScript({ bundlePath: "C:\\a'b[1]\\x.mjs", vbsPath: "C:\\v'w[2]\\h.vbs" });
    expect(s).toContain("a''b`[1`]");
    expect(s).toContain("v''w`[2`]");
  });
});

function deps(over: Partial<ServerCommandDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d: ServerCommandDeps = {
    platform: "win32",
    runPowerShell: vi.fn(async () => 0),
    fetchHealth: vi.fn(async () => ({ ok: true, db: true })),
    healthUrl: healthUrl(4000),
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
  it("install on win32 runs the install script, then reports the server running", async () => {
    const { d, out } = deps();
    expect(await runServerCommand("install", d)).toBe(0);
    expect(d.runPowerShell).toHaveBeenCalledWith(installScript(paths));
    expect(out.join("\n")).toContain("harness server is running at http://127.0.0.1:4000");
  });
  it("restart passes the vbs path and a PowerShell failure through without polling", async () => {
    const { d } = deps({ runPowerShell: vi.fn(async () => 3) });
    expect(await runServerCommand("restart", d)).toBe(3);
    expect(d.runPowerShell).toHaveBeenCalledWith(restartScript({ bundlePath: paths.bundlePath, vbsPath: paths.vbsPath }));
    expect(d.fetchHealth).not.toHaveBeenCalled();
  });
  it("uninstall exits with the PowerShell code and never polls", async () => {
    const { d } = deps();
    expect(await runServerCommand("uninstall", d)).toBe(0);
    expect(d.runPowerShell).toHaveBeenCalledWith(uninstallScript({ bundlePath: paths.bundlePath, vbsPath: paths.vbsPath }));
    expect(d.fetchHealth).not.toHaveBeenCalled();
  });
  for (const cmd of ["install", "restart"] as const) {
    it(`${cmd} polls /health every 500 ms until the server answers`, async () => {
      let t = 0;
      const sleeps: number[] = [];
      let calls = 0;
      const { d, out } = deps({
        fetchHealth: vi.fn(async () => {
          if (++calls < 4) throw new Error("ECONNREFUSED");
          return { ok: true };
        }),
        sleep: async (ms) => {
          sleeps.push(ms);
          t += ms;
        },
        now: () => t,
      });
      expect(await runServerCommand(cmd, d)).toBe(0);
      expect(sleeps).toEqual([500, 500, 500]);
      expect(out.join("\n")).toContain("harness server is running at http://127.0.0.1:4000");
    });
    it(`${cmd} fails with exit 1 when the server never answers within 15 s`, async () => {
      let t = 0;
      const { d, err } = deps({
        fetchHealth: vi.fn(async () => {
          throw new Error("ECONNREFUSED");
        }),
        sleep: async (ms) => {
          t += ms;
        },
        now: () => t,
      });
      expect(await runServerCommand(cmd, d)).toBe(1);
      expect(t).toBeGreaterThanOrEqual(15_000);
      expect(t).toBeLessThanOrEqual(15_500);
      expect(err.join("\n")).toContain("harness server did not come up within 15 s; see logs/harness-server.log");
    });
  }
  it("status prints the health JSON", async () => {
    const { d, out } = deps();
    expect(await runServerCommand("status", d)).toBe(0);
    expect(out.join("\n")).toContain('{"ok":true,"db":true}');
  });
  it("status unreachable names the configured port", async () => {
    const { d, err } = deps({ healthUrl: healthUrl(4100), fetchHealth: vi.fn(async () => { throw new Error("ECONNREFUSED"); }) });
    expect(await runServerCommand("status", d)).toBe(1);
    expect(err.join("\n")).toContain("harness-server is not reachable at http://127.0.0.1:4100");
  });
});

describe("portFromEnv", () => {
  it("defaults to 4000 and reads a valid port", () => {
    expect(portFromEnv(undefined)).toBe(4000);
    expect(portFromEnv("  ")).toBe(4000);
    expect(portFromEnv(" 4100 ")).toBe(4100);
  });
  it("rejects an invalid port with the server's message", () => {
    expect(() => portFromEnv("abc")).toThrow('HARNESS_SERVER_PORT must be a port number (0-65535), got "abc"');
    expect(() => portFromEnv("70000")).toThrow("got \"70000\"");
  });
  it("healthUrl is loopback on that port", () => {
    expect(healthUrl(4100)).toBe("http://127.0.0.1:4100");
  });
});
