import { execSync, spawn } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { HARNESS_TOOL_NAMES } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { startCentre, type TestCentre } from "./testing/centre.js";
import { LONG, LONG_SCRIPT, isGone, longPids, until } from "./testing/commands.js";
import { assertIsolated } from "./testing/isolation.js";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The smoke test builds its own copy and never touches dist, the bundle the user's clients run.
const BUILT = path.join(PKG_DIR, ".smoke-dist", "harness-mcp.mjs");

let db: TestDb;
let f: GitFixture;
let centre: TestCentre;
let key: string;
let machineId: string;
let repoId: string;
/** The working directory and home of the plug: empty but for the bundle, and outside the checkout. */
let folder: string;
const clients: Client[] = [];

beforeAll(async () => {
  execSync("pnpm --filter @harness/plug exec tsup --out-dir .smoke-dist", { cwd: path.resolve(PKG_DIR, "..", ".."), stdio: "pipe" });
  db = await createTestDb();
  f = await createGitRepo();
  await f.commit(LONG_SCRIPT, "scripts");
  await f.git(["remote", "add", "origin", "https://gitlab.example.invalid/team/smoke.git"]);
  centre = await startCentre(db);
  const issued = await centre.harness.machines.create("laptop");
  key = issued.key;
  machineId = issued.machine.id;
  repoId = (await centre.harness.repos.init(centre.harness.localMachine, f.dir, { name: "smoke" })).id;
  await db.prisma.repo.update({ where: { id: repoId }, data: { status: "ready" } });
}, 180_000);
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "hm-plug-"));
  await copyFile(BUILT, path.join(folder, "harness-mcp.mjs"));
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
afterAll(async () => {
  await centre?.stop();
  await f?.dispose();
  await db?.dispose();
});

const environment = (extra: Record<string, string> = {}): Record<string, string> => ({
  HARNESS_CENTRE_URL: centre.url,
  HARNESS_KEY: key,
  PATH: process.env.PATH ?? "",
  HOME: folder,
  USERPROFILE: folder,
  HOMEDRIVE: path.parse(folder).root.replace(/[\\/]+$/, ""),
  HOMEPATH: folder.slice(path.parse(folder).root.length - 1),
  ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
  ...extra,
});

interface Running {
  client: Client;
  stderr(): string;
  call(name: string, args: Record<string, unknown>): Promise<any>;
}
async function connect(nodeArgs: string[] = []): Promise<Running> {
  const env = environment();
  assertIsolated({ ...getDefaultEnvironment(), ...env }); // what the SDK starts it with
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeArgs, "harness-mcp.mjs"],
    cwd: folder,
    env,
    stderr: "pipe",
  });
  let err = "";
  transport.stderr!.on("data", (d) => (err += String(d)));
  const client = new Client({ name: "smoke", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(transport);
  return {
    client,
    stderr: () => err,
    async call(name, args) {
      const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      if (r.isError) throw new Error(r.content[0]!.text);
      return JSON.parse(r.content[0]!.text);
    },
  };
}
async function task(name: string, verification: string): Promise<string> {
  await db.prisma.feature.create({ data: { repoId, key: name, behavior: "b", verification } });
  return f.worktree(`feat/${name}`);
}

/** Runs the bundle with `input` on stdin until it exits by itself. */
async function runOnce(env: Record<string, string>, input: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  assertIsolated(env);
  const child = spawn(process.execPath, ["harness-mcp.mjs"], { cwd: folder, env, windowsHide: true });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += String(d);
    child.stdin.end();
  });
  child.stderr.on("data", (d) => (stderr += String(d)));
  child.stdin.on("error", () => {});
  if (input) child.stdin.write(input);
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, stdout, stderr };
}
const INITIALIZE =
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
  }) + "\n";

describe("built harness-mcp", () => {
  it("is one file that imports nothing but Node", async () => {
    const code = await readFile(BUILT, "utf8");
    const imported = [...code.matchAll(/^\s*(?:import|export)\b[^;"'`]*?["']([^"'\n]+)["']/gm)].map((m) => m[1]!);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((m) => !builtinModules.includes(m.replace(/^node:/, "")))).toEqual([]);
    expect(code).not.toMatch(/(?:from|import|require)\s*\(?\s*["'](?:@prisma\/|pg["'/]|@harness\/)/);
  });

  it("takes a task from claim to handoff, with nothing but its folder, a URL and a key", async () => {
    const plug = await connect();
    expect((await plug.client.listTools()).tools.map((t) => t.name).sort()).toEqual([...HARNESS_TOOL_NAMES].sort());
    const wt = await task("F01", `node -e "process.exit(process.env.HARNESS_KEY ? 1 : 0)"`);
    const ctx = await plug.call("harness_get_context", { repoRoot: wt });
    await plug.call("harness_claim_task", { repoRoot: wt, key: "F01" });
    const { run, feature } = await plug.call("harness_verify_feature", { repoRoot: wt, key: "F01", waitSec: 60 });
    expect(run.status, run.stderrTail).toBe("passed");
    expect(feature.state).toBe("passing");
    expect(await plug.call("harness_handoff", { repoRoot: wt, summary: "done" })).toMatchObject({ clean: true, issues: [] });
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: ctx.session.id } })).machineId).toBe(machineId);

    const files = await readdir(path.join(folder, ".harness", "plug"));
    expect(files).toHaveLength(1);
    const cached = await readFile(path.join(folder, ".harness", "plug", files[0]!), "utf8");
    expect(cached + plug.stderr()).not.toContain(key);
  }, 120_000);

  it("closing stdin during a verify leaves no process and no open session, and keeps the claim", async () => {
    const plug = await connect();
    const wt = await task("F02", LONG);
    const { session } = await plug.call("harness_get_context", { repoRoot: wt });
    await plug.call("harness_claim_task", { repoRoot: wt, key: "F02" });
    plug.call("harness_verify_feature", { repoRoot: wt, key: "F02", waitSec: 60 }).catch(() => {});
    const { pid } = plug.client.transport as StdioClientTransport;
    const pids = [pid!, ...(await longPids(wt))];
    const started = Date.now();
    await plug.client.close();
    expect(Date.now() - started).toBeLessThan(2000); // after 2 s the client would kill it
    await until(() => pids.every(isGone));
    await until(async () => (await db.prisma.session.findUniqueOrThrow({ where: { id: session.id } })).status === "abandoned");
    await until(async () => (await db.prisma.verificationRun.findFirstOrThrow({ where: { command: LONG } })).status === "error");
    expect(await db.prisma.feature.findFirstOrThrow({ where: { repoId, key: "F02" } })).toMatchObject({
      state: "active",
      claimBranch: "feat/F02",
      claimMachineId: machineId,
    });
  }, 90_000);

  it("does not cut off a tool that runs for more than a minute", async () => {
    // In the plug, a delay of a minute or more passes a hundred times faster: this command takes 150 such seconds.
    const faster = "const real = setTimeout; globalThis.setTimeout = (f, ms, ...a) => real(f, ms >= 60000 ? ms / 100 : ms, ...a);";
    const plug = await connect(["--import", `data:text/javascript,${encodeURIComponent(faster)}`]);
    const wt = await task("F03", `node -e "setTimeout(() => {}, 1500)"`);
    await plug.call("harness_get_context", { repoRoot: wt });
    await plug.call("harness_claim_task", { repoRoot: wt, key: "F03" });
    const { run } = await plug.call("harness_verify_feature", { repoRoot: wt, key: "F03", waitSec: 60 });
    expect(run.status).toBe("passed");
    expect(run.durationMs).toBeGreaterThan(1400);
  }, 90_000);

  it("writes only protocol messages to stdout, and the key nowhere", async () => {
    const wrong = "hm_wrong-key";
    const { code, stdout, stderr } = await runOnce(environment({ HARNESS_KEY: ` ${wrong}\n` }), INITIALIZE);
    expect(code).toBe(0);
    const lines = stdout.trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toMatchObject([{ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "harness-mcp" } } }]);
    expect(stderr).toContain("Machines page");
    expect(stdout + stderr).not.toContain(wrong);
  }, 30_000);

  it("without a key exits and says where to get one", async () => {
    const { code, stdout, stderr } = await runOnce(environment({ HARNESS_KEY: "" }), "");
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^harness-mcp: HARNESS_KEY is not set\. .*Machines page.*\n$/);
  }, 30_000);
});
