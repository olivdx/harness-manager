import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHarness, HARNESS_TOOL_NAMES, type Harness, type Machine } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { createMcpHttpHandler, type McpHttpHandler, type McpHttpOptions } from "./http.js";

let db: TestDb;
let harness: Harness;
let f: GitFixture;

let handler: McpHttpHandler | undefined;
let server: http.Server | undefined;
let base = "";
const clients: Client[] = [];

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  f = await createGitRepo();
  await harness.repos.init(harness.localMachine, f.dir, { name: "http", hardConstraints: [], checkCommands: [] });
});

afterEach(async () => {
  // Every client, handler and listener a test started is closed, also when the test failed half way.
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await handler?.close();
  handler = undefined;
  if (server) {
    const s = server;
    server = undefined;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  }
});

afterAll(async () => {
  await harness?.shutdown();
  await f?.dispose();
  await db?.dispose();
});

/** The handler behind node:http on a random loopback port, with the JSON body parsed as the host server will. */
async function start(opts: McpHttpOptions = {}, h0: Harness = harness): Promise<McpHttpHandler> {
  const h = createMcpHttpHandler(h0, { sweepIntervalMs: 0, ...opts });
  handler = h;
  server = http.createServer((req, res) => {
    void (async () => {
      let body: unknown;
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const text = Buffer.concat(chunks).toString("utf8");
        body = text === "" ? undefined : JSON.parse(text);
      }
      await h.handle(req, res, body);
    })().catch((e: unknown) => {
      res.statusCode = 500;
      res.end(String(e));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`;
  return h;
}

async function connect(): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(new URL(base));
  const client = new Client({ name: "http-test", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(transport);
  return { client, transport };
}

type Content = Array<{ type: string; text?: string }>;
const textOf = (r: unknown) => (r as { content: Content }).content[0]!.text!;

/** Opens (or reuses) the harness session of `repoRoot` over MCP and returns its id. */
async function openSession(client: Client, repoRoot: string): Promise<string> {
  const r = await client.callTool({ name: "harness_get_context", arguments: { repoRoot } });
  expect(r.isError, textOf(r)).toBeFalsy();
  return JSON.parse(textOf(r)).session.id as string;
}

const statusOf = async (id: string) => (await db.prisma.session.findUniqueOrThrow({ where: { id } })).status;

/** Polls until `cond` holds (up to 5 s), for effects the handler starts without awaiting. */
async function waitFor(what: string, cond: () => Promise<boolean>): Promise<void> {
  const stop = Date.now() + 5000;
  while (!(await cond())) {
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const INIT_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};

/** A raw POST to /mcp (node:http, so the Host header can be forged too). */
function rawPost(headers: Record<string, string>, body: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      base,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d: string) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

describe("MCP over Streamable HTTP", () => {
  it("initialize, list tools, call a tool", async () => {
    const h = await start();
    const { client, transport } = await connect();
    expect(transport.sessionId).toBeTruthy();
    expect(h.sessionCount()).toBe(1);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...HARNESS_TOOL_NAMES].sort());
    const id = await openSession(client, f.dir);
    expect(await statusOf(id)).toBe("open");
  });

  it("two MCP sessions in two worktrees are isolated", async () => {
    const h = await start();
    const wtA = await f.worktree("http/iso-a");
    const wtB = await f.worktree("http/iso-b");
    const a = await connect();
    const b = await connect();
    expect(a.transport.sessionId).not.toBe(b.transport.sessionId);
    const [sidA, sidB] = await Promise.all([openSession(a.client, wtA), openSession(b.client, wtB)]);
    expect(sidA).not.toBe(sidB);
    expect(h.sessionCount()).toBe(2);

    await a.transport.terminateSession();
    expect(await statusOf(sidA)).toBe("abandoned");
    expect(await statusOf(sidB)).toBe("open");
    expect(h.sessionCount()).toBe(1);
  });

  it("DELETE abandons the harness sessions this MCP session owns", async () => {
    const h = await start();
    const wt1 = await f.worktree("http/del-1");
    const wt2 = await f.worktree("http/del-2");
    const { client, transport } = await connect();
    const s1 = await openSession(client, wt1);
    const s2 = await openSession(client, wt2);

    await transport.terminateSession();
    expect(await statusOf(s1)).toBe("abandoned");
    expect(await statusOf(s2)).toBe("abandoned");
    expect(h.sessionCount()).toBe(0);
  });

  it("reconnect: closing the old MCP session keeps the session the new one now owns", async () => {
    const h = await start();
    const w = await f.worktree("http/reconnect");
    const c1 = await connect();
    const sid = await openSession(c1.client, w);
    const c2 = await connect();
    expect(await openSession(c2.client, w)).toBe(sid);

    await c1.transport.terminateSession();
    expect(await statusOf(sid)).toBe("open");
    expect(h.sessionCount()).toBe(1);

    // the new owner's end still releases it
    await c2.transport.terminateSession();
    expect(await statusOf(sid)).toBe("abandoned");
  });

  it("idle MCP sessions are closed and their harness sessions abandoned", async () => {
    let clock = 1_000_000;
    const h = await start({ idleMs: 1000, now: () => clock });
    const wIdle = await f.worktree("http/idle");
    const wBusy = await f.worktree("http/busy");
    const idle = await connect();
    const busy = await connect();
    const sidIdle = await openSession(idle.client, wIdle);
    const sidBusy = await openSession(busy.client, wBusy);
    const oldId = idle.transport.sessionId!;

    clock += 600;
    await busy.client.listTools(); // every request refreshes lastSeen
    clock += 401;
    expect(await h.sweepIdle()).toBe(1);
    expect(h.sessionCount()).toBe(1);
    expect(await statusOf(sidIdle)).toBe("abandoned");
    expect(await statusOf(sidBusy)).toBe("open");

    clock += 1001;
    expect(await h.sweepIdle()).toBe(1);
    expect(h.sessionCount()).toBe(0);
    expect(await statusOf(sidBusy)).toBe("abandoned");

    const res = await rawPost({ "mcp-session-id": oldId }, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(res.status).toBe(404);
  });

  it("a harness session a tool call touches after its MCP session ended is abandoned", async () => {
    // getContext opens the session, then waits at a gate: the MCP session ends while the call is still running.
    let inside!: () => void;
    const entered = new Promise<void>((r) => (inside = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let opened: string | undefined;
    const gated: Harness = {
      ...harness,
      context: {
        getContext: async (machine: Machine, root: string) => {
          const r = await harness.context.getContext(machine, root);
          if (r.managed) opened = r.session.id;
          inside();
          await gate;
          return r;
        },
      } as unknown as Harness["context"],
    };
    let clock = 1_000_000;
    const h = await start({ idleMs: 1000, now: () => clock }, gated);
    const w = await f.worktree("http/late-touch");
    const { client } = await connect();
    void client.callTool({ name: "harness_get_context", arguments: { repoRoot: w } }).catch(() => {});
    await entered;

    clock += 1001;
    expect(await h.sweepIdle()).toBe(1); // nothing touched yet, so nothing to abandon
    expect(await statusOf(opened!)).toBe("open");

    release(); // the late touch now arrives from an ended MCP session
    await waitFor("the late-touched session to be abandoned", async () => (await statusOf(opened!)) === "abandoned");
  });

  it("unknown session id → 404", async () => {
    const h = await start();
    const res = await rawPost({ "mcp-session-id": randomUUID() }, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32001 }, id: null });
    expect(h.sessionCount()).toBe(0);
  });

  it("foreign Origin → 403 and no session", async () => {
    const h = await start();
    const res = await fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: "http://evil.example" },
      body: JSON.stringify(INIT_BODY),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden origin" });
    expect(h.sessionCount()).toBe(0);

    const forged = await rawPost({ host: "evil.example" }, INIT_BODY);
    expect(forged.status).toBe(403);
    expect(JSON.parse(forged.body)).toEqual({ error: "forbidden host" });
    expect(h.sessionCount()).toBe(0);

    // a loopback Origin is fine
    const okRes = await rawPost({ origin: "http://localhost:3000" }, INIT_BODY);
    expect(okRes.status).toBe(200);
    expect(h.sessionCount()).toBe(1);
  });
});
