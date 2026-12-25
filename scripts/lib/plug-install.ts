// harness-mcp.exe for Windows: the plug's bundle and Node in one file, so that a client's configuration needs
// no path. It goes to ~/.local/bin, the usual folder for a user's own programs: often it is on the PATH already,
// and then clients find it without a restart. scripts/plug.ts runs this.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sq } from "./server-task.js";

const EXE = "harness-mcp.exe";
/** Builds that did not finish, and versions that still ran when they were replaced. */
const LEFTOVER = /^harness-mcp\.\d+\.(old|new)\.exe$/;
/** What harness-mcp says when it starts without a key: proof that the whole bundle loaded. */
const STARTED = "HARNESS_KEY is not set";

export interface PlugCommandDeps {
  platform: NodeJS.Platform;
  home: string;
  nodePath: string;
  bundlePath: string;
  /** Runs a program without HARNESS_KEY; `code` is null when it could not start or did not end in time. */
  run(file: string, args: string[]): Promise<{ code: number | null; output: string }>;
  /** Runs a Windows PowerShell script; resolves its exit code. */
  runPowerShell(script: string): Promise<number>;
  log(message: string): void;
  error(message: string): void;
}

/**
 * Adds `dir` to the user's PATH unless it is there. Reads the value as it is stored: the usual ways to change
 * it write %VAR% entries back expanded.
 */
export function addToPathScript(dir: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$dir = '${sq(dir)}'`,
    "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
    "$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    "$ours = @($old -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).Trim().TrimEnd('\\') -eq $dir })",
    "if ($ours.Count -eq 0) {",
    "  $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }",
    "  $new = if ($old.Trim(';') -eq '') { $dir } else { $old.TrimEnd(';') + ';' + $dir }",
    "  $key.SetValue('Path', $new, $kind)",
    // Removing a variable that does not exist changes nothing, but tells running programs to read the environment again.
    "  [Environment]::SetEnvironmentVariable('HARNESS_PATH_CHANGED', $null, 'User')",
    "}",
  ].join("\n");
}

const configuration = JSON.stringify(
  { mcpServers: { harness: { command: "harness-mcp", env: { HARNESS_KEY: "<key from the Machines page>" } } } },
  null,
  2,
);

/** Windows does not delete a program that runs. */
function removeIfNotRunning(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // The next install tries again.
  }
}

function removeLeftovers(bin: string): void {
  if (!existsSync(bin)) return;
  for (const name of readdirSync(bin)) if (LEFTOVER.test(name)) removeIfNotRunning(path.join(bin, name));
}

/** Puts `built` in the place of `exe`. A program that runs can be renamed, so no client has to be closed. */
function replace(exe: string, built: string, aside: string): void {
  const hadOne = existsSync(exe);
  if (hadOne) renameSync(exe, aside);
  try {
    renameSync(built, exe);
  } catch (e) {
    if (hadOne) renameSync(aside, exe);
    throw e;
  }
}

/** Why it failed, or undefined when `output` is a harness-mcp that starts. */
async function build(d: PlugCommandDeps, output: string): Promise<string | undefined> {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "harness-mcp-build-"));
  try {
    const config = path.join(tmp, "sea.json");
    writeFileSync(config, JSON.stringify({ main: d.bundlePath, mainFormat: "module", output, disableExperimentalSEAWarning: true }));
    const built = await d.run(d.nodePath, ["--build-sea", config]);
    if (built.code !== 0) {
      const old = built.output.includes("bad option") ? " This needs a newer Node: install the current version and try again." : "";
      return `Node could not build ${EXE}.${old}\n${built.output.trim()}`;
    }
    const started = await d.run(output, []);
    if (!started.output.includes(STARTED)) return `the new ${EXE} did not start as expected (Node 26 or newer is needed to build it).\n${started.output.trim()}`;
    return undefined;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function install(d: PlugCommandDeps, bin: string): Promise<number> {
  const exe = path.join(bin, EXE);
  mkdirSync(bin, { recursive: true });
  removeLeftovers(bin);
  const built = path.join(bin, `harness-mcp.${process.pid}.new.exe`);
  try {
    const problem = await build(d, built);
    if (problem !== undefined) {
      d.error(problem);
      return 1;
    }
    replace(exe, built, path.join(bin, `harness-mcp.${process.pid}.old.exe`));
  } finally {
    removeLeftovers(bin);
  }
  d.log(`installed ${exe}`);
  if ((await d.runPowerShell(addToPathScript(bin))) !== 0) {
    d.error(`could not add ${bin} to your PATH: add it yourself, or use the full path of ${EXE} as "command"`);
    return 1;
  }
  d.log(`${bin} is on your PATH. If a client does not find harness-mcp, sign out of Windows and in again.`);
  d.log(`Configuration for Claude Code (~/.claude.json) and Cursor (~/.cursor/mcp.json):\n${configuration}`);
  return 0;
}

/** Leaves the folder on the PATH: other programs use it too. */
function uninstall(d: PlugCommandDeps, bin: string): number {
  const exe = path.join(bin, EXE);
  if (existsSync(exe)) renameSync(exe, path.join(bin, `harness-mcp.${process.pid}.old.exe`));
  removeLeftovers(bin);
  d.log(`removed ${exe}`);
  return 0;
}

export async function runPlugCommand(cmd: "install" | "uninstall", d: PlugCommandDeps): Promise<number> {
  if (d.platform !== "win32") {
    d.error(`plug:${cmd} is Windows-only; configure the client with "command": "node" and "args": ["${d.bundlePath}"] instead`);
    return 1;
  }
  const bin = path.join(d.home, ".local", "bin");
  return cmd === "install" ? install(d, bin) : uninstall(d, bin);
}
