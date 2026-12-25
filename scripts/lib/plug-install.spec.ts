import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addToPathScript, removeFromPathScript, runPlugCommand, type PlugCommandDeps } from "./plug-install.js";

const MISSING_KEY = "harness-mcp: HARNESS_KEY is not set. Issue a key …";

let home: string;
let bin: string;
let exe: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "hm-plug-install-"));
  bin = path.join(home, ".harness", "bin");
  exe = path.join(bin, "harness-mcp.exe");
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

type Run = PlugCommandDeps["run"];

/** Stands in for `node --build-sea` and for the first start of what it built. */
function fakeRun(o: { build?: Awaited<ReturnType<Run>>; start?: Awaited<ReturnType<Run>> } = {}) {
  return vi.fn<Run>(async (_file, args) => {
    if (args[0] !== "--build-sea") return o.start ?? { code: 1, output: MISSING_KEY };
    if (o.build) return o.build;
    const config = JSON.parse(readFileSync(args[1]!, "utf8")) as { output: string };
    writeFileSync(config.output, "new");
    return { code: 0, output: "" };
  });
}

const powerShell = (code: number) => vi.fn<PlugCommandDeps["runPowerShell"]>(async () => code);

function deps(over: Partial<Pick<PlugCommandDeps, "platform"> & { run: ReturnType<typeof fakeRun>; runPowerShell: ReturnType<typeof powerShell> }> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d = {
    platform: "win32" as NodeJS.Platform,
    home,
    nodePath: "C:\\node\\node.exe",
    bundlePath: "D:\\hm\\packages\\plug\\dist\\harness-mcp.mjs",
    run: fakeRun(),
    runPowerShell: powerShell(0),
    log: (m: string) => out.push(m),
    error: (m: string) => err.push(m),
    ...over,
  };
  return { d, out, err };
}

function installed(content: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(exe, content);
}

describe("plug:install", () => {
  it("builds one exe from the bundle, puts its folder on the PATH and prints the short configuration", async () => {
    const configs: unknown[] = [];
    const build = fakeRun();
    const run = vi.fn<Run>(async (file, args) => {
      if (args[0] === "--build-sea") configs.push(JSON.parse(readFileSync(args[1]!, "utf8")));
      return build(file, args);
    });
    const { d, out, err } = deps({ run });
    expect(await runPlugCommand("install", d)).toBe(0);
    expect(run.mock.calls[0]![0]).toBe(d.nodePath);
    expect(configs).toEqual([expect.objectContaining({ main: d.bundlePath, mainFormat: "module" })]);
    expect(readFileSync(exe, "utf8")).toBe("new");
    expect(readdirSync(bin)).toEqual(["harness-mcp.exe"]);
    expect(d.runPowerShell.mock.calls).toEqual([[addToPathScript(bin)]]);
    expect(out.join("\n")).toContain('"command": "harness-mcp"');
    expect(err).toEqual([]);
  });

  it("replaces an earlier version", async () => {
    installed("old");
    const { d } = deps();
    expect(await runPlugCommand("install", d)).toBe(0);
    expect(readFileSync(exe, "utf8")).toBe("new");
    expect(readdirSync(bin)).toEqual(["harness-mcp.exe"]);
  });

  it("removes what earlier installs had to leave behind, and no other file", async () => {
    installed("old");
    writeFileSync(path.join(bin, "harness-mcp.123.old.exe"), "older");
    writeFileSync(path.join(bin, "harness-mcp.123.new.exe"), "broken");
    writeFileSync(path.join(bin, "other.exe"), "keep");
    expect(await runPlugCommand("install", deps().d)).toBe(0);
    expect(readdirSync(bin).sort()).toEqual(["harness-mcp.exe", "other.exe"]);
  });

  it.each([
    ["Node cannot build it", { build: { code: 9, output: "node: bad option: --build-sea" } }, "newer Node"],
    ["what it built does not start", { start: { code: 1, output: "SyntaxError: Cannot use import" } }, "SyntaxError"],
    ["what it built never ends", { start: { code: null, output: "" } }, "did not start"],
  ])("keeps the earlier version when %s", async (_when, answers, says) => {
    installed("old");
    const { d, err } = deps({ run: fakeRun(answers) });
    expect(await runPlugCommand("install", d)).toBe(1);
    expect(readFileSync(exe, "utf8")).toBe("old");
    expect(readdirSync(bin)).toEqual(["harness-mcp.exe"]);
    expect(d.runPowerShell).not.toHaveBeenCalled();
    expect(err.join("\n")).toContain(says);
  });

  it("says so when only the PATH could not be changed", async () => {
    const { d, err } = deps({ runPowerShell: powerShell(1) });
    expect(await runPlugCommand("install", d)).toBe(1);
    expect(existsSync(exe)).toBe(true);
    expect(err.join("\n")).toContain(bin);
  });

  it("points to the node configuration outside Windows, and changes nothing", async () => {
    const { d, err } = deps({ platform: "linux" });
    expect(await runPlugCommand("install", d)).toBe(1);
    expect(err.join("\n")).toContain(d.bundlePath);
    expect(d.run).not.toHaveBeenCalled();
    expect(existsSync(bin)).toBe(false);
  });
});

describe("plug:uninstall", () => {
  it("removes the exe and the PATH entry, and leaves the rest of ~/.harness", async () => {
    installed("old");
    writeFileSync(path.join(home, ".harness", "secret.key"), "k");
    const { d } = deps();
    expect(await runPlugCommand("uninstall", d)).toBe(0);
    expect(existsSync(exe)).toBe(false);
    expect(readFileSync(path.join(home, ".harness", "secret.key"), "utf8")).toBe("k");
    expect(d.runPowerShell.mock.calls).toEqual([[removeFromPathScript(bin)]]);
  });

  it("does nothing harmful when it was never installed", async () => {
    expect(await runPlugCommand("uninstall", deps().d)).toBe(0);
  });
});

describe("the PATH scripts", () => {
  it.each([addToPathScript, removeFromPathScript])("keep %%VAR%% entries and the value's kind, and quote the folder", (script) => {
    const s = script("C:\\Users\\O'Neil\\.harness\\bin");
    expect(s).toContain("'C:\\Users\\O''Neil\\.harness\\bin'");
    expect(s).toContain("DoNotExpandEnvironmentNames");
    expect(s).toContain("GetValueKind");
  });
});
