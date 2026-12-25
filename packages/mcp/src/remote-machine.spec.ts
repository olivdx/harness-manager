import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PingRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHarness, localOps, type Harness, type Machine } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { describeMachineOps } from "@harness/core/testing/machine-contract";
import { createMcpHttpHandler, type McpHttpHandler, type McpHttpOptions } from "./http.js";
import { connectFakePlug, type FakePlug, type FakePlugOptions } from "./testing/fake-plug.js";

const PASS = `node -e "process.exit(0)"`;
/** Runs for a minute, after writing its pid to pid.txt. */
const LONG = `node -e "require('fs').writeFileSync('pid.txt',process.pid+';');setTimeout(()=>{},60000)"`;

let db: TestDb;
let harness: Harness;
let clock = Date.now();
let names = 0;
const closers: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, allowKeyless: true });
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});
afterAll(async () => {
  await harness?.shutdown();
  await db?.dispose();
});

async function start(opts: McpHttpOptions = {}, h: Harness = harness): Promise<{ url: string; handler: McpHttpHandler; cut: () => void }> {
  const handler = createMcpHttpHandler(h, { sweepIntervalMs: 0, now: () => clock, ...opts });
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString("utf8");
      await handler.handle(req, res, text === "" ? undefined : JSON.parse(text));
    })().catch((e: unknown) => {
      if (!res.headersSent) res.statusCode = 500;
      res.end(String(e));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    await handler.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, handler, cut: () => server.closeAllConnections() };
}

const addMachine = async () => {
  const name = `laptop-${++names}`;
  const { machine, key } = await harness.machines.create(name);
  return { id: machine.id, name, key };
};
async function plug(o: FakePlugOptions): Promise<FakePlug> {
  const p = await connectFakePlug(o);
  closers.push(() => p.client.close());
  return p;
}
/** The centre's view of a connected machine. */
const machineOf = (id: string): Machine => {
  const m = harness.machines.connected().find((x) => x.id === id);
  if (!m) throw new Error(`machine ${id} is not connected`);
  return m;
};

/** A repo that is ready, with tasks F01... that verify with `verification`. */
async function readyRepo(verification = PASS, tasks = 2): Promise<{ git: GitFixture; repoId: string }> {
  const git = await createGitRepo();
  closers.unshift(() => git.dispose());
  await git.git(["remote", "add", "origin", `https://gitlab.example.invalid/team/${path.basename(path.dirname(git.dir))}.git`]);
  const { id } = await harness.repos.init(harness.localMachine, git.dir, { name: "r" });
  await db.prisma.repo.update({ where: { id }, data: { status: "ready" } });
  for (let i = 1; i <= tasks; i++) {
    await db.prisma.feature.create({ data: { repoId: id, key: `F0${i}`, behavior: "b", verification } });
  }
  return { git, repoId: id };
}
const sessionStatus = async (id: string) => (await db.prisma.session.findUniqueOrThrow({ where: { id } })).status;
const runOf = (repoId: string) => db.prisma.verificationRun.findFirstOrThrow({ where: { repoId }, orderBy: { queuedAt: "desc" } });
const until = (cond: () => unknown, timeout = 5000) =>
  vi.waitFor(async () => expect(await cond()).toBeTruthy(), { timeout, interval: 25 });

/** Waits until LONG runs in `wt` and returns its pid. */
async function longPid(wt: string): Promise<number> {
  const file = path.join(wt, "pid.txt");
  await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith(";"), 20_000);
  return Number.parseInt(readFileSync(file, "utf8"), 10);
}
function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};
async function post(url: string, headers: Record<string, string>, body: unknown = INIT) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, session: res.headers.get("mcp-session-id"), text: await res.text() };
}
const bearer = (key: string, protocol = "1") => ({ authorization: `Bearer ${key}`, "x-harness-protocol": protocol });
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list" };

describeMachineOps("remote", async () => {
  const database = await createTestDb();
  const h = createHarness({ prisma: database.prisma, databaseUrl: database.url });
  const { url } = await start({}, h);
  const own = closers.splice(0); // open for the whole suite, not for one test
  const { machine, key } = await h.machines.create("contract");
  const skills = await createGitRepo();
  const p = await connectFakePlug({ url, key, ops: localOps({ skillsDir: path.join(path.dirname(skills.dir), "skills") }) });
  return {
    ops: h.machines.connected().find((m) => m.id === machine.id)!.ops,
    close: async () => {
      await p.close();
      for (const c of own) await c();
      await skills.dispose();
      await h.shutdown();
      await database.dispose();
    },
  };
});

describe("the first operations of a connection", () => {
  it("work at once and share one wait for the plug to listen", async () => {
    const { url } = await start();
    const m = await addMachine();
    let pings = 0;
    await plug({
      url,
      key: m.key,
      maxParallel: 3,
      prepare: (client) =>
        client.setRequestHandler(PingRequestSchema, async () => {
          pings++;
          return {};
        }),
    });
    const machine = machineOf(m.id);
    expect(machine).toMatchObject({ name: m.name, maxParallelRuns: 3 });
    const answers = await Promise.all([1, 2, 3].map(() => machine.ops.worktreeExists(process.cwd())));
    expect(answers).toEqual([true, true, true]);
    expect(await machine.ops.worktreeExists("/nope")).toBe(false);
    expect(pings).toBe(1);
  });

  it("an operation right after the plug's stream broke waits for the plug to listen again", async () => {
    const { url, cut } = await start();
    const m = await addMachine();
    await plug({ url, key: m.key });
    const { ops } = machineOf(m.id);
    expect(await ops.worktreeExists("/nope")).toBe(false);
    cut();
    await new Promise((r) => setTimeout(r, 100)); // the centre hears that the stream closed
    expect(await ops.worktreeExists(process.cwd())).toBe(true);
  }, 20_000);
});

describe("keys", () => {
  it("a wrong key gets 401, which names the Machines page but not the key", async () => {
    const { url, handler } = await start();
    const { key } = await addMachine();
    const wrong = `hm_${"A".repeat(43)}`;
    for (const authorization of [`Bearer ${wrong}`, "Bearer", `Basic ${key}`]) {
      const res = await post(url, { ...bearer(wrong), authorization });
      expect(res.status).toBe(401);
      expect(JSON.parse(res.text)).toMatchObject({ jsonrpc: "2.0", error: { message: expect.stringContaining("Machines page") }, id: null });
      expect(res.text).not.toContain(wrong);
      expect(res.text).not.toContain(key);
    }
    expect(handler.sessionCount()).toBe(0);
  });

  it("an open session answers only to the key of the machine that opened it, checked every time", async () => {
    const { url } = await start();
    const [mine, other] = [await addMachine(), await addMachine()];
    const { session } = await post(url, bearer(mine.key));
    const headers = { "mcp-session-id": session!, "mcp-protocol-version": "2025-06-18" };
    expect((await post(url, { ...headers, ...bearer(mine.key) }, LIST)).status).toBe(200);
    expect((await post(url, { ...headers, ...bearer(other.key) }, LIST)).status).toBe(401);
    expect((await post(url, headers, LIST)).status).toBe(401);
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(url, { method, headers: { accept: "text/event-stream", ...headers, ...bearer(other.key) } });
      expect(res.status).toBe(401);
    }
    // Without the connection being told, as when another process replaced the key.
    await db.prisma.machine.update({ where: { id: mine.id }, data: { keyHash: null } });
    expect((await post(url, { ...headers, ...bearer(mine.key) }, LIST)).status).toBe(401);
  });

  it("a keyless session does not answer to a key", async () => {
    const { url } = await start();
    const { key } = await addMachine();
    const { session } = await post(url, {});
    const headers = { "mcp-session-id": session!, "mcp-protocol-version": "2025-06-18" };
    expect((await post(url, { ...headers, ...bearer(key) }, LIST)).status).toBe(401);
    expect((await post(url, headers, LIST)).status).toBe(200);
  });

  it("without a key: 401 once keyless clients are switched off", async () => {
    const strict = createHarness({ prisma: db.prisma, databaseUrl: db.url, allowKeyless: false });
    const { url, handler } = await start({}, strict);
    const res = await post(url, {});
    expect(res.status).toBe(401);
    expect(res.text).toContain("Machines page");
    expect(handler.sessionCount()).toBe(0);
    const { key } = await addMachine();
    expect((await post(url, bearer(key))).status).toBe(200);
  });

  it.each([
    ["2", "2"],
    [undefined, "unknown"],
    ["<b>1</b>", "unknown"],
  ])("a plug with protocol header %s is told to update", async (protocol, shown) => {
    const { url, handler } = await start();
    const { key } = await addMachine();
    const res = await post(url, { authorization: `Bearer ${key}`, ...(protocol ? { "x-harness-protocol": protocol } : {}) });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text).error.message).toBe(
      `This harness-mcp speaks protocol ${shown}; the centre needs 1. Update harness-mcp on this machine.`,
    );
    expect(handler.sessionCount()).toBe(0);
  });

  it("a key replaced while its client connects does not get in", async () => {
    const { url, handler } = await start();
    const m = await addMachine();
    const real = harness.machines.authenticate.bind(harness.machines);
    const spy = vi.spyOn(harness.machines, "authenticate").mockImplementationOnce(async (key) => {
      const who = await real(key);
      await harness.machines.reissueKey(m.id);
      return who;
    });
    const res = await post(url, bearer(m.key));
    spy.mockRestore();
    expect(res.status).toBe(401);
    expect(handler.sessionCount()).toBe(0);
    expect(harness.machines.connected().map((x) => x.id)).not.toContain(m.id);
  });

  it("answers 503 without details when the key cannot be checked", async () => {
    const { url } = await start();
    const { key } = await addMachine();
    const spy = vi.spyOn(harness.machines, "authenticate").mockRejectedValueOnce(new Error(`no database for ${key}`));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(url, bearer(key));
    const logged = JSON.stringify(log.mock.calls);
    spy.mockRestore();
    log.mockRestore();
    expect(res.status).toBe(503);
    expect(res.text + logged).not.toContain(key);
  });

  it("revoking a machine ends its session and the command it runs within 5 s", async () => {
    const { url, handler } = await start();
    const { git, repoId } = await readyRepo(LONG);
    const wt = await git.worktree("feat/revoke");
    const m = await addMachine();
    const p = await plug({ url, key: m.key });
    const { session } = await p.call("harness_get_context", { repoRoot: wt });
    await p.call("harness_claim_task", { repoRoot: wt, key: "F01" });
    void p.call("harness_verify_feature", { repoRoot: wt, key: "F01" }).catch(() => {});
    const pid = await longPid(wt);

    const at = Date.now();
    await harness.machines.revoke(m.id);
    await until(() => isGone(pid));
    await until(async () => (await runOf(repoId)).status === "error");
    expect(Date.now() - at).toBeLessThan(5000);
    expect((await runOf(repoId)).stderrTail).toBe(`harness: the connection to ${m.name} was lost`);
    expect(await sessionStatus(session.id)).toBe("abandoned");
    expect(handler.sessionCount()).toBe(0);
    await expect(p.client.listTools()).rejects.toThrow();
  });
});

describe("several plugs", () => {
  it("two machines on one worktree path each go from context to handoff without mixing", async () => {
    const { url } = await start();
    const { git, repoId } = await readyRepo();
    const wt = await git.worktree("feat/both");
    const machines = [await addMachine(), await addMachine()];
    const [a, b] = await Promise.all(machines.map((m) => plug({ url, key: m.key })));
    const args = { repoRoot: wt };

    const [ca, cb] = [await a!.call("harness_get_context", args), await b!.call("harness_get_context", args)];
    expect(cb.session.id).not.toBe(ca.session.id);
    expect((await a!.call("harness_claim_task", { ...args, key: "F01" })).claimWorktree).toBe(ca.session.worktreePath);
    const seen = await b!.call("harness_get_context", args);
    expect(seen.claim).toBeNull();
    expect(seen.activeElsewhere).toMatchObject([{ key: "F01", machineName: machines[0]!.name }]);
    await expect(b!.call("harness_verify_feature", { ...args, key: "F01" })).rejects.toThrow(machines[0]!.name);
    await b!.call("harness_claim_task", { ...args, key: "F02" });

    const verified = await Promise.all([
      a!.call("harness_verify_feature", { ...args, key: "F01", waitSec: 60 }),
      b!.call("harness_verify_feature", { ...args, key: "F02", waitSec: 60 }),
    ]);
    expect(verified.map((v) => [v.run.status, v.feature.state])).toEqual([
      ["passed", "passing"],
      ["passed", "passing"],
    ]);
    const claims = await db.prisma.feature.findMany({ where: { repoId }, orderBy: { key: "asc" } });
    expect(claims.map((f) => f.claimMachineId)).toEqual(machines.map((m) => m.id));

    expect(await a!.call("harness_handoff", { ...args, summary: "done" })).toMatchObject({ clean: true });
    expect(await sessionStatus(cb.session.id)).toBe("open");
    expect(await b!.call("harness_handoff", { ...args, summary: "done" })).toMatchObject({ clean: true });
  });

  it("closing one of two plugs of a machine leaves the shared session and the other's run alone", async () => {
    const { url } = await start();
    const { git, repoId } = await readyRepo(LONG);
    const wt = await git.worktree("feat/shared");
    const m = await addMachine();
    const first = await plug({ url, key: m.key });
    const second = await plug({ url, key: m.key });
    const args = { repoRoot: wt };
    const { session } = await first.call("harness_get_context", args);
    expect((await second.call("harness_get_context", args)).session.id).toBe(session.id);
    await second.call("harness_claim_task", { ...args, key: "F01" });
    void second.call("harness_verify_feature", { ...args, key: "F01" }).catch(() => {});
    const pid = await longPid(wt);
    await first.call("harness_list_features", args); // the first is the last to use the session

    await first.close();
    expect(await sessionStatus(session.id)).toBe("open");
    expect(isGone(pid)).toBe(false);
    expect((await runOf(repoId)).status).toBe("running");

    await second.close();
    expect(await sessionStatus(session.id)).toBe("abandoned");
    await until(async () => (await runOf(repoId)).status === "error");
    await until(() => isGone(pid));
  });
});

describe("liveness", () => {
  it("90 s of silence closes a plug, ends its run and frees the slot; a keyless client stays", async () => {
    const { url, handler } = await start();
    const { git, repoId } = await readyRepo(LONG);
    const wt = await git.worktree("feat/silent");
    const m = await addMachine();
    await post(url, {}); // keyless
    const silent = await plug({ url, key: m.key, maxParallel: 1 });
    const { session } = await silent.call("harness_get_context", { repoRoot: wt });
    await silent.call("harness_claim_task", { repoRoot: wt, key: "F01" });
    void silent.call("harness_verify_feature", { repoRoot: wt, key: "F01" }).catch(() => {});
    await longPid(wt);

    clock += 90_000;
    expect(await handler.sweepIdle()).toBe(0);
    clock += 1000;
    expect(await handler.sweepIdle()).toBe(1);
    expect(handler.sessionCount()).toBe(1);
    await until(async () => (await runOf(repoId)).status === "error");
    expect(await sessionStatus(session.id)).toBe("abandoned");
    expect(await db.prisma.feature.findFirst({ where: { repoId, key: "F01" } })).toMatchObject({ state: "active" });

    // Back again, as after a laptop's sleep: the only slot is free.
    await db.prisma.feature.updateMany({ where: { repoId }, data: { verification: PASS } });
    const back = await plug({ url, key: m.key, maxParallel: 1 });
    expect((await back.call("harness_get_context", { repoRoot: wt })).claim.key).toBe("F01");
    expect((await back.call("harness_verify_feature", { repoRoot: wt, key: "F01", waitSec: 30 })).run.status).toBe("passed");
  });

  it("cancelling the verify call leaves the run to finish", async () => {
    const { url } = await start();
    const { git, repoId } = await readyRepo(`node -e "setTimeout(()=>{},2000)"`);
    const wt = await git.worktree("feat/cancel");
    const p = await plug({ url, key: (await addMachine()).key });
    await p.call("harness_get_context", { repoRoot: wt });
    await p.call("harness_claim_task", { repoRoot: wt, key: "F01" });
    const cancel = new AbortController();
    const call = p.client.callTool({ name: "harness_verify_feature", arguments: { repoRoot: wt, key: "F01" } }, undefined, {
      signal: cancel.signal,
    });
    const refused = expect(call).rejects.toThrow();
    await until(async () => (await db.prisma.verificationRun.count({ where: { repoId, status: "running" } })) === 1);
    cancel.abort();
    await refused;
    const { id } = await runOf(repoId);
    await until(async () => (await runOf(repoId)).status !== "running", 15_000);
    await until(async () => (await p.call("harness_get_run", { repoRoot: wt, runId: id })).feature.state === "passing");
    expect((await p.call("harness_get_run", { repoRoot: wt, runId: id })).run.status).toBe("passed");
  });

  it("writes when a machine was last seen at most once a minute", async () => {
    const { url } = await start();
    const m = await addMachine();
    const seen = async () => (await db.prisma.machine.findUniqueOrThrow({ where: { id: m.id } })).lastSeenAt?.getTime();
    const at = (clock += 1000);
    const p = await plug({ url, key: m.key });
    await until(async () => (await seen()) === at);
    clock += 59_000;
    await p.client.listTools();
    clock += 1000;
    const later = clock;
    await p.client.listTools();
    await until(async () => (await seen()) !== at);
    expect(await seen()).toBe(later);
  });
});
