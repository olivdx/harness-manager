import http from "node:http";
import { writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHarness, HARNESS_TOOL_NAMES } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { connectFakePlug } from "@harness/mcp/testing";
import { HarnessServerError, startServer, type StartedServer } from "./server.js";

let db: TestDb;
let f: GitFixture;
let repoId: string;
const servers: StartedServer[] = [];
const clients: Client[] = [];
const blockers: net.Server[] = [];

beforeAll(async () => {
  db = await createTestDb();
  f = await createGitRepo();
  const setup = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  repoId = (await setup.repos.init(setup.localMachine, f.dir, { name: "server", hardConstraints: [], checkCommands: [] })).id;
  await setup.shutdown();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  // Every client, server and blocker a test started is closed, also when the test failed half way.
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close();
  for (const b of blockers.splice(0)) await new Promise<void>((resolve) => b.close(() => resolve()));
});

afterAll(async () => {
  await f?.dispose();
  await db?.dispose();
});

/** A server on a free loopback port with its own harness (close() shuts the harness down). */
async function start(): Promise<StartedServer> {
  const harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  const s = await startServer({ harness, port: 0, mcp: { sweepIntervalMs: 0 } });
  servers.push(s);
  return s;
}

async function connect(url: string): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
  const client = new Client({ name: "server-test", version: "0" }, { capabilities: {} });
  clients.push(client);
  await client.connect(transport);
  return { client, transport };
}

type Content = Array<{ type: string; text?: string }>;
const textOf = (r: unknown) => (r as { content: Content }).content[0]!.text!;
const statusOf = async (id: string) => (await db.prisma.session.findUniqueOrThrow({ where: { id } })).status;

async function openSession(client: Client, repoRoot: string): Promise<string> {
  const r = await client.callTool({ name: "harness_get_context", arguments: { repoRoot } });
  expect(r.isError, textOf(r)).toBeFalsy();
  return JSON.parse(textOf(r)).session.id as string;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * A raw request to the server (node:http). With `headersOnly` it resolves as soon as the response
 * headers arrive and then drops the connection (for a GET that opens a never-ending SSE stream).
 */
function raw(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown,
  headersOnly = false,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      if (headersOnly) {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: "" });
        req.destroy();
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on("error", (e) => (headersOnly ? undefined : reject(e)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const INIT_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};

describe("startServer", () => {
  it("serves the API and MCP on one port", async () => {
    const s = await start();
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const health = await raw(`${s.url}/health`, "GET", {});
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true, db: true });

    const { client, transport } = await connect(s.url);
    expect(transport.sessionId).toBeTruthy();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...HARNESS_TOOL_NAMES].sort());
    const wt = await f.worktree("server/one-port");
    const id = await openSession(client, wt);
    expect(await statusOf(id)).toBe("open");
  });

  it("passes bodyless GET and DELETE and the SSE Accept negotiation through to the MCP transport", async () => {
    const s = await start();
    const mcp = `${s.url}/mcp`;
    const accept = "application/json, text/event-stream";

    // Accept without text/event-stream is the transport's own 406, not Fastify's.
    const wrongAccept = await raw(mcp, "POST", { "content-type": "application/json", accept: "application/json" }, INIT_BODY);
    expect(wrongAccept.status).toBe(406);

    const init = await raw(mcp, "POST", { "content-type": "application/json", accept }, INIT_BODY);
    expect(init.status).toBe(200);
    expect(init.headers["content-type"]).toContain("text/event-stream");
    expect(init.body).toContain('"protocolVersion"');
    const sessionId = init.headers["mcp-session-id"] as string;
    expect(sessionId).toBeTruthy();
    const session = { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" };

    const stream = await raw(mcp, "GET", { accept: "text/event-stream", ...session }, undefined, true);
    expect(stream.status).toBe(200);
    expect(stream.headers["content-type"]).toContain("text/event-stream");

    const del = await raw(mcp, "DELETE", session);
    expect(del.status).toBe(200);
    const after = await raw(mcp, "GET", { accept: "text/event-stream", ...session });
    expect(after.status).toBe(404);
  });

  it("no request timeout: long MCP streams are not cut by Fastify or node:http", async () => {
    const s = await start();
    // initialConfig holds requestTimeout at runtime; Fastify's typings leave it out.
    expect((s.app.initialConfig as { requestTimeout?: number }).requestTimeout).toBe(0);
    expect(s.app.initialConfig.connectionTimeout).toBe(0);
    expect(s.app.server.requestTimeout).toBe(0);
  });

  it("port in use: rejects with a HarnessServerError naming the port", async () => {
    const blocker = net.createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as net.AddressInfo).port;

    const harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    const err = await startServer({ harness, port, mcp: { sweepIntervalMs: 0 } }).catch((e: unknown) => e);
    await harness.shutdown();
    expect(err).toBeInstanceOf(HarnessServerError);
    expect((err as Error).message).toBe(`port ${port} on 127.0.0.1 is already in use`);
  });

  it("port in an excluded range (EACCES): rejects with a one-line HarnessServerError naming the port and the netsh check", async () => {
    // A real EACCES needs a Windows excluded port range: simulate the listen error instead.
    const spy = vi.spyOn(net.Server.prototype, "listen").mockImplementationOnce(function (this: net.Server) {
      process.nextTick(() =>
        this.emit("error", Object.assign(new Error("listen EACCES: permission denied 127.0.0.1:4000"), { code: "EACCES" })),
      );
      return this;
    });
    const harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    const err = await startServer({ harness, port: 4000, mcp: { sweepIntervalMs: 0 } }).catch((e: unknown) => e);
    spy.mockRestore();
    await harness.shutdown();
    expect(err).toBeInstanceOf(HarnessServerError);
    const msg = (err as Error).message;
    expect(msg).toContain("port 4000 on 127.0.0.1");
    expect(msg).toContain("netsh int ipv4 show excludedportrange protocol=tcp");
    expect(msg).not.toContain("\n");
  });

  it("close() abandons sessions and stops listening", async () => {
    const s = await start();
    const { client } = await connect(s.url);
    const wt = await f.worktree("server/close");
    const mcpOwned = await openSession(client, wt);
    // A session of this pid that no MCP session touched: only abandonForPid releases it.
    const orphan = (
      await db.prisma.session.create({
        data: { repoId, machineId: "local", worktreePath: "/tmp/server-orphan", branch: "b", startCommit: "abc", pid: process.pid },
      })
    ).id;
    const port = Number(new URL(s.url).port);

    await s.close();

    expect(await statusOf(mcpOwned)).toBe("abandoned");
    expect(await statusOf(orphan)).toBe("abandoned");
    const refused = await new Promise<string>((resolve) => {
      const sock = net.connect(port, "127.0.0.1");
      sock.once("connect", () => {
        sock.destroy();
        resolve("connected");
      });
      sock.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
    });
    expect(refused).toBe("ECONNREFUSED");
    await s.close(); // idempotent
  });

  it("close() refuses new MCP sessions while the MCP handler is being torn down", async () => {
    const s = await start();
    const { client } = await connect(s.url);
    await openSession(client, await f.worktree("server/closing")); // close() has a session to abandon first

    const closing = s.close();
    // Fastify itself is not closing yet (the MCP handler goes first): only the server's own guard answers.
    const late = await s.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { host: "127.0.0.1", "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: INIT_BODY,
    });
    await closing;
    expect(late.statusCode).toBe(503);
    expect(late.headers["mcp-session-id"]).toBeUndefined();
  });
});

describe("task progress", () => {
  it("is read from git while the server runs, and served without a request for it", async () => {
    const wt = await f.worktree("server/progress");
    writeFileSync(path.join(wt, "new.txt"), "x");
    const task = await db.prisma.feature.create({
      data: {
        repoId, key: "PROGRESS", behavior: "b", verification: "true", state: "active",
        claimMachineId: "local", claimWorktree: wt, claimBranch: "server/progress",
      },
    });
    try {
      const harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
      const stop = vi.spyOn(harness.progress, "stop");
      const s = await startServer({ harness, port: 0, mcp: { sweepIntervalMs: 0 } });
      servers.push(s);
      await vi.waitFor(
        async () => {
          const { agents } = JSON.parse((await raw(`${s.url}/live`, "GET", {})).body);
          expect(agents).toContainEqual(
            expect.objectContaining({ worktreePath: wt, progress: { commits: 0, files: 1, changedAt: expect.any(String) } }),
          );
        },
        { timeout: 10_000, interval: 100 },
      );
      expect(stop).not.toHaveBeenCalled();
      await s.close();
      expect(stop).toHaveBeenCalled();
    } finally {
      await db.prisma.feature.delete({ where: { id: task.id } });
    }
  });
});

describe("HARNESS_ALLOW_KEYLESS", () => {
  const post = (s: StartedServer, headers: Record<string, string> = {}) =>
    raw(`${s.url}/mcp`, "POST", { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, INIT_BODY);

  /** For the machine the centre runs on: the repo has no remote, so no other machine has it. */
  async function newKey(s: StartedServer): Promise<string> {
    const res = await raw(`${s.url}/machines/local/key`, "POST", { "content-type": "application/json" }, {});
    expect(res.status, res.body).toBe(200);
    return (JSON.parse(res.body) as { key: string }).key;
  }

  it("0: refuses a client without a key and says where to get one", async () => {
    vi.stubEnv("HARNESS_ALLOW_KEYLESS", "0");
    const s = await start();
    const res = await post(s);
    expect(res.status).toBe(401);
    expect(res.headers["mcp-session-id"]).toBeUndefined();
    expect(JSON.parse(res.body).error.message).toContain("Machines page");
    await expect(connect(s.url)).rejects.toThrow("Machines page");
  });

  it("0: a plug with a key works, and the dashboard's API needs none", async () => {
    vi.stubEnv("HARNESS_ALLOW_KEYLESS", "0");
    const s = await start();
    const key = await newKey(s);
    const plug = await connectFakePlug({ url: `${s.url}/mcp`, key });
    clients.push(plug.client);
    const { session } = await plug.call("harness_get_context", { repoRoot: await f.worktree("server/keyed") });
    expect(await statusOf(session.id)).toBe("open");

    for (const route of ["/health", "/repos", "/live", "/machines"]) {
      expect((await raw(s.url + route, "GET", {})).status, route).toBe(200);
    }
  });

  it("unset: a client without a key works as the local machine, next to one with a key", async () => {
    vi.stubEnv("HARNESS_ALLOW_KEYLESS", undefined);
    const s = await start();
    const { client } = await connect(s.url);
    const id = await openSession(client, await f.worktree("server/keyless"));
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id } })).machineId).toBe("local");
    const plug = await connectFakePlug({ url: `${s.url}/mcp`, key: await newKey(s) });
    clients.push(plug.client);
    expect((await plug.client.listTools()).tools).toHaveLength(HARNESS_TOOL_NAMES.length);
  });
});
