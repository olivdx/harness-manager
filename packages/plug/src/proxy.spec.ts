import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HARNESS_TOOL_NAMES, localOps } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { connectFakePlug, type FakePlug } from "@harness/mcp/testing";
import { connectAgent, type Agent } from "./testing/agent.js";
import { startCentre, relayTo, type Relay, type TestCentre } from "./testing/centre.js";
import { LONG, LONG_SCRIPT, isGone, longPids, until } from "./testing/commands.js";
import { assertTemporary } from "./testing/isolation.js";

let db: TestDb;
let f: GitFixture;
let centre: TestCentre;
let machine: { id: string; key: string };
let repoId: string;
let home: string;
let names = 0;
const closers: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  db = await createTestDb();
  f = await createGitRepo();
  await f.commit(LONG_SCRIPT, "scripts");
  await f.git(["remote", "add", "origin", "https://gitlab.example.invalid/team/plug.git"]);
  centre = await startCentre(db);
  machine = await addMachine();
  repoId = (await centre.harness.repos.init(centre.harness.localMachine, f.dir, { name: "plug" })).id;
  await db.prisma.repo.update({ where: { id: repoId }, data: { status: "ready" } });
});
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "hm-plug-"));
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
});
afterAll(async () => {
  await centre?.stop();
  await f?.dispose();
  await db?.dispose();
});

async function addMachine(): Promise<{ id: string; key: string }> {
  const { machine, key } = await centre.harness.machines.create(`laptop-${++names}`);
  return { id: machine.id, key };
}
async function agent(o: Partial<Parameters<typeof connectAgent>[0]> = {}): Promise<Agent> {
  const a = await connectAgent({ url: centre.url, key: machine.key, home, ...o });
  closers.push(() => a.plug.close());
  return a;
}
/** A client of the centre without the plug under test in between. */
function connectDirectly(): Promise<FakePlug> {
  const skillsDir = path.join(home, "skills");
  assertTemporary(skillsDir);
  return connectFakePlug({ url: `${centre.url}/mcp`, key: machine.key, ops: localOps({ skillsDir }) });
}
async function relay(): Promise<Relay> {
  const r = await relayTo(centre.url);
  closers.push(() => r.die().catch(() => {}));
  return r;
}
const connections = async (id = machine.id) => (await centre.machines()).find((m) => m.id === id)!.connections;
/** A worktree whose agent holds a new task that verifies with `verification`. */
async function claimed(a: Agent, verification = "node -e 0"): Promise<{ wt: string; key: string }> {
  const key = `T${++names}`;
  await db.prisma.feature.create({ data: { repoId, key, behavior: "b", verification } });
  const wt = await f.worktree(`feat/${key}`);
  await a.ok("harness_get_context", { repoRoot: wt });
  await a.ok("harness_claim_task", { repoRoot: wt, key });
  return { wt, key };
}
const lastRun = () => db.prisma.verificationRun.findFirstOrThrow({ where: { repoId }, orderBy: { queuedAt: "desc" } });
/** Shorter waits, for tests in which the centre does not come back. */
const HASTY = { start: 300, call: 300 };

describe("while connected", () => {
  it("shows the agent exactly what the centre has", async () => {
    const direct = await connectDirectly();
    closers.push(() => direct.close());
    const { client } = await agent();
    expect(client.getInstructions()).toBe(direct.client.getInstructions());
    expect(await client.listTools()).toEqual(await direct.client.listTools());
    expect((await client.listTools()).tools).toHaveLength(HARNESS_TOOL_NAMES.length);
    const prompts = await client.listPrompts();
    expect(prompts.prompts.length).toBeGreaterThan(0);
    expect(prompts).toEqual(await direct.client.listPrompts());
  });

  it("passes prompts, tool errors and protocol errors through unchanged", async () => {
    const direct = await connectDirectly();
    closers.push(() => direct.close());
    const { client } = await agent();
    const { prompts } = await client.listPrompts();
    const simple = prompts.find((p) => !p.arguments?.some((a) => a.required))!;
    expect(await client.getPrompt({ name: simple.name, arguments: {} })).toEqual(
      await direct.client.getPrompt({ name: simple.name, arguments: {} }),
    );
    const bad = { name: "harness_claim_task", arguments: { repoRoot: f.dir, key: "no such key!" } };
    const refused = await client.callTool(bad);
    expect(refused.isError).toBe(true);
    expect(refused).toEqual(await direct.client.callTool(bad));

    const errorOf = (c: typeof client) => c.getPrompt({ name: "nope" }).then(() => undefined, (e) => ({ code: e.code, message: e.message }));
    expect(await errorOf(client)).toEqual(await errorOf(direct.client));
    expect(await errorOf(client)).toMatchObject({ code: expect.any(Number) });
  });

  it("answers only what it offers", async () => {
    const { client } = await agent();
    await expect(client.listResources()).rejects.toMatchObject({ code: -32601 });
  });

  it("uses the agent's workspace root when repoRoot is omitted", async () => {
    const wt = await f.worktree("roots");
    const a = await agent({ roots: [pathToFileURL(wt).href] });
    const ctx = await a.ok("harness_get_context");
    expect(ctx.session.branch).toBe("roots");
  });

  it("tells the centre when the workspace root changes", async () => {
    const roots = [pathToFileURL(await f.worktree("roots-a")).href];
    const a = await agent({ roots });
    expect((await a.ok("harness_get_context")).session.branch).toBe("roots-a");
    roots[0] = pathToFileURL(await f.worktree("roots-b")).href;
    await a.client.sendRootsListChanged();
    await until(async () => (await a.ok("harness_get_context")).session.branch === "roots-b");
  });

  it("hands progress and cancellation on, and a cancelled call leaves its run alone", async () => {
    const r = await relay();
    const a = await agent({ url: r.url });
    const { wt, key } = await claimed(a, LONG);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const progress: string[] = [];
      const cancel = new AbortController();
      const verify = a.client.callTool({ name: "harness_verify_feature", arguments: { repoRoot: wt, key, waitSec: 60 } }, undefined, {
        signal: cancel.signal,
        onprogress: (p) => progress.push(p.message ?? ""),
      });
      verify.catch(() => {});
      const pids = await longPids(wt);
      vi.advanceTimersByTime(10_000); // the centre reports progress this often
      await until(() => progress.length > 0);
      expect(progress).toContain("still working");

      cancel.abort("no longer needed");
      await expect(verify).rejects.toThrow("no longer needed");
      await until(() => /notifications\/cancelled.*no longer needed/.test(r.sent()));
      expect((await lastRun()).status).toBe("running");
      expect(pids.map(isGone)).toEqual([false, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is listed under the agent's own name and version, also after the centre restarted", async () => {
    const a = await agent({ name: "cursor-test", version: "1.2.3" });
    const b = await agent({ name: "claude-test", version: "4" });
    const clients = async () => (await connections()).map((c) => `${c.client?.name} ${c.client?.version}`).sort();
    expect(await clients()).toEqual(["claude-test 4", "cursor-test 1.2.3"]);
    await centre.stop();
    await centre.start();
    await Promise.all([a, b].map((x) => x.ok("harness_get_context", { repoRoot: f.dir })));
    expect(await clients()).toEqual(["claude-test 4", "cursor-test 1.2.3"]);
  });

  it("reports the machine's parallel runs", async () => {
    await agent();
    expect(centre.harness.machines.connected().map((m) => m.maxParallelRuns)).toEqual([2]);
  });

  it("does not show the key to a command", async () => {
    vi.stubEnv("HARNESS_KEY", machine.key);
    try {
      const a = await agent();
      const { wt, key } = await claimed(a, `node -e "process.stdout.write('key='+process.env.HARNESS_KEY)"`);
      await a.ok("harness_verify_feature", { repoRoot: wt, key, waitSec: 30 });
      expect((await lastRun()).stdoutTail.trim()).toBe("key=undefined");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the skills on this machine", () => {
  it("lose one that the centre no longer has when the plug connects, and gain one when it is loaded", async () => {
    const skillsDir = path.join(home, ".harness", "skills");
    const body = "---\nname: kept\ndescription: d\n---\n# Kept\n";
    const file = { path: "SKILL.md", content: Buffer.from(body), size: body.length, isText: true };
    await localOps({ skillsDir }).writeSkill("kit", "gone", [{ path: "SKILL.md", contentBase64: "" }], "tree0");
    await db.prisma.skillSource.create({
      data: {
        name: "kit",
        url: "https://github.com/acme/kit",
        owner: "acme",
        repo: "kit",
        ref: "main",
        path: "skills",
        skills: {
          create: { key: "kit:kept", dir: "kept", name: "kept", description: "d", body, commitSha: "c1", treeSha: "tree1", files: { create: file } },
        },
      },
    });
    const a = await agent();
    await until(async () => !(await readdir(path.join(skillsDir, "kit")).catch((): string[] => [])).includes("gone"));
    const { baseDir } = await a.ok("harness_get_skill", { name: "kit:kept" });
    expect(baseDir).toBe(path.join(skillsDir, "kit", "kept"));
    expect(await readFile(path.join(baseDir, "SKILL.md"), "utf8")).toBe(body);
    expect(await localOps({ skillsDir }).skillTrees()).toEqual({ "kit:kept": "tree1" });
  });
});

describe("when the agent closes", () => {
  it("stops its commands and leaves the centre at once", async () => {
    const m = await addMachine();
    const a = await agent({ key: m.key });
    const { wt, key } = await claimed(a, LONG);
    a.call("harness_verify_feature", { repoRoot: wt, key, waitSec: 60 }).catch(() => {});
    const pids = await longPids(wt);
    const started = Date.now();
    await a.plug.close();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await connections(m.id)).toEqual([]);
    await until(() => pids.every(isGone), 3000);
    await until(async () => (await lastRun()).status === "error");
    expect(await db.prisma.feature.findFirst({ where: { repoId, key } })).toMatchObject({ state: "active" });
  });

  it("closes within 2 s when the centre no longer answers", async () => {
    const r = await relay();
    const a = await agent({ url: r.url });
    r.mute(true);
    const started = Date.now();
    await a.plug.close();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("without a centre at the start", () => {
  it("works from the last lists, then connects by itself and tells the agent what changed", async () => {
    const first = await agent();
    const { tools } = await first.client.listTools();
    const instructions = first.client.getInstructions();
    await first.plug.close();
    // The centre had one tool less when it was last seen.
    const dir = path.join(home, ".harness", "plug");
    const [file] = await readdir(dir);
    const cached = JSON.parse(await readFile(path.join(dir, file!), "utf8"));
    cached.tools.pop();
    await writeFile(path.join(dir, file!), JSON.stringify(cached));

    await centre.stop();
    let a: Agent;
    try {
      a = await agent({ timing: HASTY });
      expect(a.client.getInstructions()).toBe(instructions);
      expect((await a.client.listTools()).tools).toEqual(tools.slice(0, -1));
      const r = await a.call("harness_get_context", { repoRoot: f.dir });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^ERROR: .*\nWHY: .*\nFIX: /);
      expect(r.text).toContain(`${centre.url}/health`);
    } finally {
      await centre.start();
    }
    await until(() => a.changes.length > 0, 10_000);
    expect(a.changes).toEqual(["notifications/tools/list_changed"]);
    expect((await a.client.listTools()).tools).toEqual(tools);
    expect((await a.ok("harness_get_context", { repoRoot: f.dir })).managed).toBe(true);
  });

  it("offers only a status tool the first time ever, then everything", async () => {
    await centre.stop();
    let a: Agent;
    try {
      a = await agent({ timing: HASTY });
      expect(await a.toolNames()).toEqual(["harness_connection_status"]);
      expect((await a.client.listPrompts()).prompts).toEqual([]);
      expect(a.client.getInstructions()).toContain("harness_connection_status");
      const { text } = await a.call("harness_connection_status");
      expect(text).toContain("Not connected");
      expect(text).toContain(`${centre.url}/health`);
    } finally {
      await centre.start();
    }
    await until(() => a.changes.length === 2, 10_000);
    expect([...a.changes].sort()).toEqual(["notifications/prompts/list_changed", "notifications/tools/list_changed"]);
    expect(await a.toolNames()).toHaveLength(HARNESS_TOOL_NAMES.length);
    // A client that ignores list_changed still offers the old tool.
    expect((await a.call("harness_connection_status")).text).toContain(`Connected to ${centre.url}`);
  });

  it("a call waits for a centre that comes back within 5 s", async () => {
    await centre.stop();
    let restarted: Promise<void> | undefined;
    try {
      const a = await agent({ timing: { start: 100 } });
      restarted = new Promise((r) => setTimeout(r, 700)).then(() => centre.start());
      expect((await a.ok("harness_get_context", { repoRoot: f.dir })).managed).toBe(true);
    } finally {
      await (restarted ?? centre.start());
    }
  });
});

describe("a refused connection", () => {
  it("a wrong key names the Machines page and never shows the key", async () => {
    const key = "hm_this-is-not-a-key";
    const a = await agent({ key });
    const started = Date.now();
    const answers = [await a.call("harness_get_context", { repoRoot: f.dir }), await a.call("harness_connection_status")];
    expect(Date.now() - started).toBeLessThan(2000); // no use waiting for this one
    for (const { text } of answers) expect(text).toContain("Machines page");
    expect(answers[0]!.isError).toBe(true);
    expect(a.log.join("\n")).toContain("Machines page");
    expect([...answers.map((r) => r.text), ...a.log].join("\n")).not.toContain(key);
  });

  it("a revoked key ends the connection, stops its commands and says so", async () => {
    const m = await addMachine();
    const a = await agent({ key: m.key });
    const { wt, key } = await claimed(a, LONG);
    a.call("harness_verify_feature", { repoRoot: wt, key, waitSec: 60 }).catch(() => {});
    const pids = await longPids(wt);
    await centre.harness.machines.revoke(m.id);
    await until(() => pids.every(isGone));
    expect((await a.call("harness_list_features", { repoRoot: wt })).text).toContain("Machines page");
  });

  async function answering(status: number, body: (req: http.IncomingMessage) => string): Promise<string> {
    const server = http.createServer((req, res) => {
      req.resume();
      res.writeHead(status, { "content-type": "application/json" }).end(body(req));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.unshift(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("shows the centre's words when it refuses the protocol", async () => {
    const message = "This harness-mcp speaks protocol 1; the centre needs 2. Update harness-mcp on this machine.";
    const url = await answering(400, () => JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }));
    const a = await agent({ url, timing: HASTY });
    expect((await a.call("harness_connection_status")).text).toContain(message);
  });

  it("hides the key when something else at that address sends it back", async () => {
    const url = await answering(500, (req) => `<p>${req.headers.authorization}</p>`);
    const a = await agent({ url, timing: HASTY });
    const { text } = await a.call("harness_connection_status");
    expect(text).toContain("500");
    expect(text + a.log.join("\n")).not.toContain(machine.key);
  });
});

describe("when the centre goes away", () => {
  it("the next call works after a restart, without a new client", async () => {
    const a = await agent();
    await a.ok("harness_get_context", { repoRoot: f.dir });
    await centre.stop();
    await centre.start();
    const [one, two] = await Promise.all([
      a.ok("harness_get_context", { repoRoot: f.dir }),
      a.ok("harness_list_docs", { repoRoot: f.dir }),
    ]);
    expect(one.managed).toBe(true);
    expect(two).toEqual([]);
    expect(a.changes).toEqual([]); // the lists are the same
  });

  it("sends a call once more when the centre no longer knows the session", async () => {
    const r = await relay();
    const a = await agent({ url: r.url });
    // The session ends while the plug cannot hear it, as after a laptop's sleep.
    r.mute(true);
    await centre.stop();
    await centre.start();
    r.mute(false);
    // One of these hears first that the session is gone; that must not spoil the others.
    const calls = Array.from({ length: 5 }, () => a.ok("harness_list_docs", { repoRoot: f.dir }));
    expect(await Promise.all(calls)).toEqual([[], [], [], [], []]);
  });

  it("does not repeat a call that may have been applied", async () => {
    const r = await relay();
    const a = await agent({ url: r.url });
    await a.ok("harness_get_context", { repoRoot: f.dir });
    const { knowledge } = centre.harness;
    const real = knowledge.addDecision.bind(knowledge);
    const add = vi.spyOn(knowledge, "addDecision").mockImplementation(async (...args) => {
      const decision = await real(...args);
      await r.die();
      return decision;
    });
    const key = `D${++names}`;
    const { text, isError } = await a.call("harness_add_decision", {
      repoRoot: f.dir,
      key,
      title: "t",
      rationale: "r",
      date: "2026-12-25",
    });
    expect(isError).toBe(true);
    expect(text).toContain("may have been applied");
    expect(text).toContain("harness_list_features");
    expect(text).toContain("harness_get_context");
    await r.live();
    const decisions = await a.ok("harness_list_decisions", { repoRoot: f.dir });
    expect(decisions.map((d: { key: string }) => d.key)).toEqual([key]);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("answers a call whose own answer got lost while the centre is still there", async () => {
    const r = await relay();
    const m = await addMachine();
    const a = await agent({ url: r.url, key: m.key });
    const { wt, key } = await claimed(a, LONG);
    const verify = a.call("harness_verify_feature", { repoRoot: wt, key, waitSec: 60 });
    const pids = await longPids(wt);
    r.breakThose("harness_verify_feature");
    expect((await verify).text).toContain("may have been applied");
    // The connection itself lives on, and so does the run.
    expect(pids.map(isGone)).toEqual([false, false]);
    expect(await connections(m.id)).toHaveLength(1);
  });

  it("stops its commands within 5 s when the centre dies during a verify", async () => {
    const r = await relay();
    const a = await agent({ url: r.url });
    const { wt, key } = await claimed(a, LONG);
    const verify = a.call("harness_verify_feature", { repoRoot: wt, key, waitSec: 60 });
    const pids = await longPids(wt);
    await r.die();
    await until(() => pids.every(isGone), 5000);
    expect((await verify).text).toContain("may have been applied");
  });

  it("gives up a centre that is silent for too long, and connects again", async () => {
    const r = await relay();
    const a = await agent({ url: r.url, timing: { ping: 100, silent: 1000 } });
    const { wt, key } = await claimed(a, LONG);
    a.call("harness_verify_feature", { repoRoot: wt, key, waitSec: 60 }).catch(() => {});
    const pids = await longPids(wt);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // answered pings keep it
    expect(pids.map(isGone)).toEqual([false, false]);
    r.mute(true);
    await until(() => pids.every(isGone));
    r.mute(false);
    await r.die(); // whatever hangs on the muted relay
    await r.live();
    expect((await a.ok("harness_get_context", { repoRoot: wt })).managed).toBe(true);
  });
});
