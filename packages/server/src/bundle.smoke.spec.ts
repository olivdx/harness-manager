import { execSync, spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHarness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The smoke test builds its own copy next to dist (same depth, so installDir and node_modules resolve the
// same way) and never touches dist, the bundle the running host server uses.
const SMOKE_DIR = ".smoke-dist";
const BUNDLE = path.join(PKG_DIR, SMOKE_DIR, "harness-server.mjs");
const DB_DOWN = "postgresql://harness:harness@127.0.0.1:1/none";

let db: TestDb;
let fixture: GitFixture;

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface Spawned {
  child: ChildProcess;
  port: number;
  stderr(): string;
  exited: Promise<Exit>;
}

const children: Spawned[] = [];
const clients: Client[] = [];
const blockers: net.Server[] = [];

beforeAll(async () => {
  execSync(`pnpm --filter @harness/server exec tsup --out-dir ${SMOKE_DIR}`, { cwd: path.resolve(PKG_DIR, "..", ".."), stdio: "pipe" });
  db = await createTestDb();
  fixture = await createGitRepo();
  const setup = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  await setup.repos.init(setup.localMachine, fixture.dir, { name: "smoke", hardConstraints: [], checkCommands: [] });
  await setup.shutdown();
}, 180_000);

afterEach(async () => {
  // Every client, spawned server and port blocker is closed, also when a test failed half way.
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of children.splice(0)) {
    if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill();
    await s.exited;
  }
  for (const b of blockers.splice(0)) await new Promise<void>((resolve) => b.close(() => resolve()));
});

afterAll(async () => {
  await fixture?.dispose();
  await db?.dispose();
});

async function listenOnFreePort(): Promise<net.Server> {
  const s = net.createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  return s;
}

const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;

async function freePort(): Promise<number> {
  const s = await listenOnFreePort();
  const port = portOf(s);
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

function spawnServer(databaseUrl: string, port: number, extra: Record<string, string> = {}): Spawned {
  const child = spawn(process.execPath, [BUNDLE], {
    env: { ...process.env, HARNESS_DATABASE_URL: databaseUrl, HARNESS_SERVER_PORT: String(port), ...extra },
    // The IPC channel lets the test ask for the graceful shutdown on Windows, where SIGTERM cannot be caught.
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let err = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (d: string) => (err += d));
  child.stdout!.resume();
  const exited = new Promise<Exit>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const s: Spawned = { child, port, stderr: () => err, exited };
  children.push(s);
  return s;
}

async function waitListening(s: Spawned): Promise<void> {
  const stop = Date.now() + 30_000;
  while (!s.stderr().includes("harness-server listening on")) {
    if (s.child.exitCode !== null || s.child.signalCode !== null) throw new Error(`server exited early:\n${s.stderr()}`);
    if (Date.now() > stop) throw new Error(`server did not start in 30 s:\n${s.stderr()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** SIGTERM where it can be handled; on Windows (TerminateProcess) the same shutdown asked over IPC. */
function requestShutdown(s: Spawned): Promise<Exit> {
  if (process.platform === "win32") s.child.send("shutdown");
  else s.child.kill("SIGTERM");
  return s.exited;
}

async function connect(port: number): Promise<Client> {
  const client = new Client({ name: "server-smoke", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  return client;
}

async function health(port: number): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  expect(res.status).toBe(200);
  return res.json();
}

type Content = Array<{ type: string; text?: string }>;
const textOf = (r: unknown) => (r as { content: Content }).content[0]!.text!;

describe("built harness-server bundle", () => {
  it("serves /health and MCP over HTTP on one port and shuts down cleanly", async () => {
    const s = spawnServer(db.url, await freePort());
    await waitListening(s);
    expect(s.stderr()).toContain(`harness-server listening on http://127.0.0.1:${s.port} (MCP at /mcp)`);
    expect(await health(s.port)).toEqual({ ok: true, db: true });

    const client = await connect(s.port);
    const wt = await fixture.worktree("smoke/http");
    const ctx = await client.callTool({ name: "harness_get_context", arguments: { repoRoot: wt } });
    expect(ctx.isError, textOf(ctx)).toBeFalsy();
    const sessionId = JSON.parse(textOf(ctx)).session.id as string;
    const session = await db.prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.status).toBe("open");
    expect(session.pid).toBe(s.child.pid);
    const machine = () => db.prisma.machine.findUniqueOrThrow({ where: { id: session.machineId } });
    await expect.poll(async () => (await machine()).name).toBe(os.hostname());
    await client.close(); // no DELETE: the server still owns the session when it shuts down

    expect(await requestShutdown(s)).toEqual({ code: 0, signal: null });
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).status).toBe("abandoned");
    expect(s.stderr()).not.toContain("fatal");
  }, 90_000);

  it("HARNESS_ALLOW_KEYLESS=0: refuses a client without a key, and still answers /health", async () => {
    const s = spawnServer(db.url, await freePort(), { HARNESS_ALLOW_KEYLESS: "0" });
    await waitListening(s);
    await expect(connect(s.port)).rejects.toThrow("Machines page");
    expect(await health(s.port)).toEqual({ ok: true, db: true });
    expect(await requestShutdown(s)).toEqual({ code: 0, signal: null });
  }, 90_000);

  it("starts with the database down: /health reports db:false and tools answer a database ERROR", async () => {
    const s = spawnServer(DB_DOWN, await freePort());
    await waitListening(s);
    expect(await health(s.port)).toEqual({ ok: true, db: false });

    const client = await connect(s.port);
    const r = await client.callTool({ name: "harness_get_context", arguments: { repoRoot: fixture.dir } });
    expect(r.isError).toBe(true);
    expect(textOf(r).startsWith("ERROR:"), textOf(r)).toBe(true);
    expect(textOf(r)).toMatch(/database/i);
    await client.close();

    expect(await requestShutdown(s)).toEqual({ code: 0, signal: null });
    // The startup orphan sweep failed, was logged, and the server kept serving.
    expect(s.stderr()).toContain("startup orphan sweep skipped");
  }, 90_000);

  it("exits 1 with a one-line message when the port is already in use", async () => {
    const blocker = await listenOnFreePort();
    blockers.push(blocker);
    const port = portOf(blocker);
    const s = spawnServer(db.url, port);
    expect(await s.exited).toEqual({ code: 1, signal: null });
    expect(s.stderr()).toContain(`port ${port} on 127.0.0.1 is already in use`);
    expect(s.stderr()).not.toMatch(/\n\s+at /); // no stack trace
  }, 60_000);
});
