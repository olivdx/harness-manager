import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, type LiveAgent, type MachineView } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { connectFakePlug, type FakePlug } from "@harness/mcp/testing";
import { startServer, type StartedServer } from "./server.js";

let db: TestDb;
let f: GitFixture;
let harness: Harness;
let s: StartedServer;
let names = 0;
const clients: Client[] = [];
/** What no answer may contain: keys and MCP session ids. */
const secrets: string[] = [];

beforeAll(async () => {
  db = await createTestDb();
  f = await createGitRepo();
  await f.git(["remote", "add", "origin", "https://gitlab.example.invalid/team/centre.git"]);
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, allowKeyless: true });
  await harness.repos.init(harness.localMachine, f.dir, { name: "centre" });
  s = await startServer({ harness, port: 0, mcp: { sweepIntervalMs: 0 } });
});
afterEach(async () => {
  for (const c of clients.splice(0)) {
    await (c.transport as StreamableHTTPClientTransport | undefined)?.terminateSession().catch(() => {});
    await c.close();
  }
});
afterAll(async () => {
  await s?.close();
  await f?.dispose();
  await db?.dispose();
});

async function addMachine(): Promise<{ id: string; name: string; key: string }> {
  const name = `laptop-${++names}`;
  const { machine, key } = await harness.machines.create(name);
  secrets.push(key);
  return { id: machine.id, name, key };
}
async function plug(key: string, name: string, version = "1.0"): Promise<FakePlug> {
  const p = await connectFakePlug({ url: `${s.url}/mcp`, key, client: { name, version } });
  clients.push(p.client);
  secrets.push(p.transport.sessionId!);
  return p;
}
async function get<T>(url: string): Promise<T> {
  const text = await (await fetch(s.url + url)).text();
  for (const secret of secrets) expect(text).not.toContain(secret);
  return JSON.parse(text) as T;
}
const machine = async (id: string) => (await get<MachineView[]>("/machines")).find((m) => m.id === id)!;
const live = async (sessionId: string) =>
  (await get<{ agents: LiveAgent[] }>("/live")).agents.filter((a) => a.sessionId === sessionId);

describe("connections on the dashboard's API", () => {
  it("lists a client from the moment it connects, then the worktree it works in", async () => {
    const m = await addMachine();
    expect(await machine(m.id)).toMatchObject({ connected: false, connections: [] });
    const p = await plug(m.key, "claude-code", "2.1.0");
    const before = await machine(m.id);
    expect(before.connected).toBe(true);
    expect(before.connections).toEqual([
      {
        id: expect.any(String),
        client: { name: "claude-code", version: "2.1.0" },
        connectedAt: expect.any(String),
        lastSeenAt: expect.any(String),
        worktrees: [],
      },
    ]);

    const ctx = await p.call("harness_get_context", { repoRoot: await f.worktree("centre/one") });
    expect(JSON.stringify(ctx)).not.toContain(p.transport.sessionId);
    expect((await machine(m.id)).connections[0]?.worktrees).toEqual([
      { repoName: "centre", worktreePath: ctx.session.worktreePath },
    ]);
    expect(await live(ctx.session.id)).toMatchObject([
      { machineName: m.name, clients: [{ name: "claude-code", version: "2.1.0" }] },
    ]);

    await p.close();
    expect(await machine(m.id)).toMatchObject({ connected: false, connections: [] });
  });

  it("shows both clients of one worktree in its one Live row, and drops only the one that closes", async () => {
    const m = await addMachine();
    const wt = await f.worktree("centre/two");
    const claude = await plug(m.key, "claude-code");
    const cursor = await plug(m.key, "cursor");
    const { session } = await claude.call("harness_get_context", { repoRoot: wt });
    await cursor.call("harness_get_context", { repoRoot: wt });
    const names = async () => (await live(session.id)).map((a) => a.clients.map((c) => c.name));
    expect(await names()).toEqual([["claude-code", "cursor"]]);
    await claude.close();
    expect(await names()).toEqual([["cursor"]]);
    expect((await machine(m.id)).connections.map((c) => c.client?.name)).toEqual(["cursor"]);
  });

  it("lists a keyless client under the local machine, with a cleaned name", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`));
    const client = new Client({ name: `long\n${"x".repeat(500)}`, version: "1\r\n" }, { capabilities: {} });
    clients.push(client);
    await client.connect(transport);
    secrets.push(transport.sessionId!);
    expect((await machine("local")).connections).toMatchObject([
      { client: { name: `long${"x".repeat(60)}`, version: "1" }, worktrees: [] },
    ]);
  });

  it("an orphaned task has no clients", async () => {
    const repo = await db.prisma.repo.findFirstOrThrow();
    await db.prisma.feature.create({
      data: { repoId: repo.id, key: "F01", behavior: "b", verification: "v", state: "active", claimMachineId: "local", claimWorktree: "/gone" },
    });
    const { agents } = await get<{ agents: LiveAgent[] }>("/live");
    expect(agents.find((a) => a.claim?.key === "F01")).toMatchObject({ status: "orphaned", clients: [] });
  });
});

it("takes an answer of more than 10 MiB from a plug", async () => {
  const m = await addMachine();
  await plug(m.key, "big");
  const from = await f.git(["rev-parse", "HEAD"]);
  const line = "đ".repeat(500);
  const to = await f.commit({ "big.txt": `${line}\n`.repeat(12_000) }, "big");
  const { ops } = harness.machines.connected().find((x) => x.id === m.id)!;
  const lines = await ops.addedLines(f.dir, from, to);
  expect(lines).toHaveLength(12_000);
  expect(Buffer.byteLength(JSON.stringify(lines))).toBeGreaterThan(10 * 1024 * 1024);
  expect(lines.at(-1)).toEqual({ file: "big.txt", text: line });
});
