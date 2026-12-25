import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessError } from "../errors.js";
import type { Feature, Prisma, Repo } from "../generated/prisma/client.js";
import { createHarness, type Harness } from "../harness.js";
import { localOps, type Checkout, type Machine } from "../machine/index.js";
import { createTestDb, type TestDb } from "../testing/index.js";

const KEY = /^hm_[A-Za-z0-9_-]{43}$/;
const at = new Date("2026-12-25T08:00:00.000Z");

let db: TestDb;
let h: Harness;

beforeAll(async () => {
  db = await createTestDb();
  h = createHarness({ prisma: db.prisma, databaseUrl: db.url, now: () => at, allowKeyless: true });
}, 120_000);
afterAll(async () => {
  await h.shutdown();
  await db.dispose();
});
beforeEach(async () => {
  await db.prisma.repo.deleteMany();
  await db.prisma.machine.deleteMany({ where: { id: { not: "local" } } });
  await db.prisma.machine.update({ where: { id: "local" }, data: { keyHash: null, keyIssuedAt: null, revokedAt: null } });
});
afterEach(() => vi.unstubAllEnvs());

async function refusal(p: Promise<unknown>): Promise<HarnessError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(HarnessError);
  return e as HarnessError;
}
const row = (id: string) => db.prisma.machine.findUniqueOrThrow({ where: { id } });
const find = async (id: string) => (await h.machines.list()).find((m) => m.id === id);

function machineOf(m: { id: string; name: string }): Machine {
  return { id: m.id, name: m.name, maxParallelRuns: 1, closed: new AbortController().signal, ops: localOps() };
}

function makeRepo(name = "r"): Promise<Repo> {
  return db.prisma.repo.create({ data: { projectKey: `p:${randomUUID()}`, rootCommit: "root", name, status: "ready" } });
}
function makeTask(repo: Repo, key: string, data: Partial<Prisma.FeatureUncheckedCreateInput> = {}): Promise<Feature> {
  return db.prisma.feature.create({ data: { repoId: repo.id, key, behavior: "b", verification: "node x.js", ...data } });
}
const held = (machineId: string, worktree: string, state: "active" | "blocked" | "passing") => ({
  state,
  claimMachineId: machineId,
  claimWorktree: worktree,
  claimBranch: `feat/${worktree}`,
  claimedAt: at,
});
const task = (f: Feature) => db.prisma.feature.findUniqueOrThrow({ where: { id: f.id } });
const makeSession = (repo: Repo, machineId: string, worktreePath: string) =>
  db.prisma.session.create({ data: { repoId: repo.id, machineId, worktreePath, branch: "x", startCommit: "c", pid: process.pid } });

/** A checkout whose git answers are fixed: the races below are about rows, not git. */
function checkoutAt(m: { id: string; name: string }, worktreePath: string): Checkout {
  const machine = machineOf(m);
  return {
    worktreePath,
    mainCheckoutPath: worktreePath,
    rootCommit: "root",
    remoteUrl: null,
    branch: `feat/${worktreePath}`,
    headSha: "c",
    machine: { ...machine, ops: { ...machine.ops, detectMainBranch: async () => "main" } },
  };
}

/** Resolves once `n` queries of this test's database wait for a row lock. */
async function waiting(n: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const [r] = await db.prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(DISTINCT a.pid) AS n FROM pg_stat_activity a
        WHERE a.wait_event_type = 'Lock' AND a.pid IN (
          SELECT l.pid FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
          WHERE l.locktype = 'relation' AND c.relnamespace = current_schema()::regnamespace)`;
      expect(Number(r?.n)).toBeGreaterThanOrEqual(n);
    },
    { timeout: 4000, interval: 25 },
  );
}

/** Runs `change` in a transaction and keeps its locks until `release` is called. */
async function holding(change: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<() => Promise<void>> {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let changed!: () => void;
  const ready = new Promise<void>((r) => (changed = r));
  const done = db.prisma.$transaction(
    async (tx) => {
      await change(tx);
      changed();
      await released;
    },
    { timeout: 15_000 },
  );
  await Promise.race([ready, done]);
  return async () => {
    release();
    await done;
  };
}

describe("create", () => {
  it("returns a key once and stores only its hash", async () => {
    const { machine, key } = await h.machines.create("  laptop ");
    expect(key).toMatch(KEY);
    expect(machine).toEqual({
      id: expect.any(String),
      name: "laptop",
      hasKey: true,
      createdAt: expect.any(Date),
      lastSeenAt: null,
      revokedAt: null,
      connected: false,
      connections: [],
      holding: [],
    });
    const stored = await row(machine.id);
    expect(stored.keyHash).toBe(createHash("sha256").update(key).digest("hex"));
    expect(stored.keyIssuedAt).toEqual(at);
    expect(JSON.stringify(stored)).not.toContain(key.slice(3));
    expect((await h.machines.create("desk")).key).not.toBe(key);
  });

  it("refuses a name that is taken, also by a revoked machine", async () => {
    const { machine } = await h.machines.create("laptop");
    expect((await refusal(h.machines.create("laptop"))).code).toBe("VALIDATION");
    await h.machines.revoke(machine.id);
    expect((await refusal(h.machines.create("laptop"))).code).toBe("VALIDATION");
  });

  it.each([["empty", "  "], ["too long", "x".repeat(65)], ["with a control character", "lap\ntop"]])(
    "refuses a name that is %s",
    async (_what, name) => {
      expect((await refusal(h.machines.create(name))).code).toBe("VALIDATION");
    },
  );
});

describe("authenticate", () => {
  it("accepts the key with spaces and a line break around it", async () => {
    const { machine, key } = await h.machines.create("laptop");
    expect(await h.machines.authenticate(` ${key}\n`)).toEqual({ id: machine.id, name: "laptop" });
  });

  it("gives null for anything that is not a current key", async () => {
    const { machine, key } = await h.machines.create("laptop");
    const { keyHash } = await row(machine.id);
    for (const wrong of ["", "hm_", "x".repeat(100_000), `hm_${"A".repeat(43)}`, key.slice(0, -1), `${key}A`, keyHash ?? ""]) {
      expect(await h.machines.authenticate(wrong)).toBeNull();
    }
  });
});

describe("reissueKey", () => {
  it("replaces the key and keeps the machine, its tasks and its sessions", async () => {
    const { machine, key: old } = await h.machines.create("laptop");
    const repo = await makeRepo();
    const f = await makeTask(repo, "F01", held(machine.id, "wt", "active"));
    const s = await makeSession(repo, machine.id, "wt");

    const again = await h.machines.reissueKey(machine.id);
    expect(again.key).toMatch(KEY);
    expect(again.machine.id).toBe(machine.id);
    expect(await h.machines.authenticate(old)).toBeNull();
    expect(await h.machines.authenticate(again.key)).toEqual({ id: machine.id, name: "laptop" });
    expect(await task(f)).toEqual(f);
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("open");
  });

  it("gives the local machine its first key without closing its keyless connections", async () => {
    const local = { id: "local", name: "This machine" };
    const keyless = vi.fn();
    const keyed = vi.fn();
    const disconnect = h.machines.connect(machineOf(local), keyless, { keyed: false });
    h.machines.connect(machineOf(local), keyed, { keyed: true });

    const { machine, key } = await h.machines.reissueKey("local");
    expect(machine).toMatchObject({ id: "local", hasKey: true, connected: true });
    expect((await h.machines.authenticate(key))?.id).toBe("local");
    expect(keyless).not.toHaveBeenCalled();
    expect(keyed).toHaveBeenCalledTimes(1);
    disconnect();
  });

  it("refuses an unknown and a revoked machine", async () => {
    expect((await refusal(h.machines.reissueKey("nope"))).code).toBe("NOT_FOUND");
    const { machine } = await h.machines.create("laptop");
    await h.machines.revoke(machine.id);
    expect((await refusal(h.machines.reissueKey(machine.id))).code).toBe("MACHINE_REVOKED");
    expect((await row(machine.id)).keyHash).toBeNull();
  });
});

describe("connections", () => {
  it("shows a machine as connected until its last connection is gone", async () => {
    const { machine } = await h.machines.create("laptop");
    const m = machineOf(machine);
    const first = h.machines.connect(m, () => {});
    const second = h.machines.connect(machineOf(machine), () => {});
    expect((await find(machine.id))?.connected).toBe(true);
    expect(h.machines.connected()).toEqual([m]);
    first();
    first();
    expect((await find(machine.id))?.connected).toBe(true);
    second();
    expect((await find(machine.id))?.connected).toBe(false);
    expect(h.machines.connected()).toEqual([]);
  });

  it("lists each connection with its client and the open sessions it has touched", async () => {
    const { machine } = await h.machines.create("laptop");
    const repo = await makeRepo();
    const [open, ended] = [await makeSession(repo, machine.id, "w1"), await makeSession(repo, machine.id, "w2")];
    await db.prisma.session.update({ where: { id: ended.id }, data: { status: "clean" } });
    const seenAt = new Date(at.getTime() + 5000);
    const cursor = { name: "cursor", version: "3.1" };
    const first = h.machines.connect(machineOf(machine), () => {}, {
      keyed: true,
      client: cursor,
      lastSeenAt: () => seenAt,
      sessions: () => [open.id, ended.id],
    });
    const second = h.machines.connect(machineOf(machine), () => {}, { keyed: true });
    const connections = (await find(machine.id))?.connections;
    expect(connections).toEqual([
      { id: expect.any(String), client: cursor, connectedAt: at, lastSeenAt: seenAt, worktrees: [{ repoName: "r", worktreePath: "w1" }] },
      { id: expect.any(String), client: null, connectedAt: at, lastSeenAt: at, worktrees: [] },
    ]);
    expect(connections?.[0]?.id).not.toBe(connections?.[1]?.id);
    first();
    second();
    expect((await find(machine.id))?.connections).toEqual([]);
  });

  it("names the clients of a session once each, without those that sent no name", () => {
    const client = (name: string, version = "1") => ({ name, version });
    const disconnect = [client("a"), client("b"), client("a"), client("a", "2"), client(" \n"), null].map((c) =>
      h.machines.connect(machineOf({ id: "local", name: "x" }), () => {}, { keyed: false, client: c, sessions: () => ["s1"] }),
    );
    expect(h.machines.clientsOf("s1")).toEqual([client("a"), client("b"), client("a", "2")]);
    expect(h.machines.clientsOf("s2")).toEqual([]);
    for (const d of disconnect) d();
    expect(h.machines.clientsOf("s1")).toEqual([]);
  });

  it.each([
    [{ name: `  Claude\n\u0000 Code\u009b ${"x".repeat(500)}`, version: "\t2.1\r\n" }, { name: `Claude Code ${"x".repeat(52)}`, version: "2.1" }],
    [{ name: "\u202ecursor\u2028", version: "" }, { name: "cursor", version: "" }],
    [{ name: "😀".repeat(70), version: "1" }, { name: "😀".repeat(64), version: "1" }],
  ])("cleans the client's name and version", (sent, shown) => {
    const disconnect = h.machines.connect(machineOf({ id: "local", name: "x" }), () => {}, {
      keyed: false,
      client: sent,
      sessions: () => ["s1"],
    });
    expect(h.machines.clientsOf("s1")).toEqual([shown]);
    disconnect();
  });

  it.each(["reissueKey", "revoke"] as const)("%s closes only that machine's, with a reason", async (action) => {
    const { machine, key } = await h.machines.create("laptop");
    const other = (await h.machines.create("desk")).machine;
    const failing = vi.fn(() => {
      throw new Error("already gone");
    });
    const close = vi.fn();
    const closeOther = vi.fn();
    h.machines.connect(machineOf(machine), failing);
    h.machines.connect(machineOf(machine), close);
    const disconnect = h.machines.connect(machineOf(other), closeOther);

    const result = await h.machines[action](machine.id);
    expect(result.machine.connected).toBe(false);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(expect.stringContaining("laptop"));
    expect(JSON.stringify(close.mock.calls)).not.toContain(key);
    expect(closeOther).not.toHaveBeenCalled();
    disconnect();
  });
});

describe("list", () => {
  it("names the tasks each machine holds", async () => {
    const { machine } = await h.machines.create("laptop");
    const [b, a] = [await makeRepo("b"), await makeRepo("a")];
    await makeTask(b, "F01", held(machine.id, "w1", "active"));
    await makeTask(a, "F02", held(machine.id, "w2", "passing"));
    await makeTask(a, "F01", held(machine.id, "w3", "blocked"));
    await makeTask(a, "F03");
    const all = await h.machines.list();
    expect(all.map((m) => m.id)).toEqual(["local", machine.id]);
    expect(all[0]?.holding).toEqual([]);
    expect(all[1]?.holding).toEqual([
      { repo: "a", key: "F01", state: "blocked" },
      { repo: "a", key: "F02", state: "passing" },
      { repo: "b", key: "F01", state: "active" },
    ]);
  });
});

describe("revoke", () => {
  it("ends the key and gives back unfinished tasks, but not passed or merged ones", async () => {
    const { machine, key } = await h.machines.create("laptop");
    const other = (await h.machines.create("desk")).machine;
    const repo = await makeRepo();
    const active = await makeTask(repo, "F01", { ...held(machine.id, "w1", "active"), pauseNote: "halfway" });
    const blocked = await makeTask(repo, "F02", { ...held(machine.id, "w2", "blocked"), blockedReason: "needs a token" });
    const passing = await makeTask(repo, "F03", held(machine.id, "w3", "passing"));
    const merged = await makeTask(repo, "F04", { state: "merged", mergedAt: at });
    const elsewhere = await makeTask(repo, "F05", held(other.id, "w1", "active"));

    const result = await h.machines.revoke(machine.id);
    expect(result.released).toEqual(["F01", "F02"]);
    expect(result.machine).toMatchObject({
      id: machine.id,
      hasKey: false,
      revokedAt: at,
      holding: [{ repo: "r", key: "F03", state: "passing" }],
    });
    expect((await row(machine.id)).keyHash).toBeNull();
    expect(await h.machines.authenticate(key)).toBeNull();

    const free = {
      state: "not_started",
      claimMachineId: null,
      claimWorktree: null,
      claimBranch: null,
      claimedAt: null,
      blockedReason: null,
    };
    expect(await task(active)).toMatchObject({ ...free, pauseNote: "Released because machine laptop was revoked." });
    expect(await task(blocked)).toMatchObject({
      ...free,
      pauseNote: "Released because machine laptop was revoked. Was blocked: needs a token",
    });
    for (const f of [passing, merged, elsewhere]) expect(await task(f)).toEqual(f);
  });

  it("abandons its open sessions and notes the released task in their timeline", async () => {
    const { machine } = await h.machines.create("laptop");
    const repo = await makeRepo();
    await makeTask(repo, "F01", held(machine.id, "wt", "active"));
    const mine = await makeSession(repo, machine.id, "wt");
    const local = await makeSession(repo, "local", "wt");
    await h.machines.revoke(machine.id);

    const stored = (id: string) => db.prisma.session.findUniqueOrThrow({ where: { id }, include: { events: true } });
    expect(await stored(mine.id)).toMatchObject({ status: "abandoned", endedAt: at });
    expect((await stored(mine.id)).events.map((e) => [e.kind, e.name])).toEqual([["state_change", "F01: active→not_started"]]);
    expect(await stored(local.id)).toMatchObject({ status: "open", events: [] });
  });

  it("refuses an unknown machine and one already revoked", async () => {
    expect((await refusal(h.machines.revoke("nope"))).code).toBe("NOT_FOUND");
    const { machine } = await h.machines.create("laptop");
    await h.machines.revoke(machine.id);
    expect((await refusal(h.machines.revoke(machine.id))).code).toBe("MACHINE_REVOKED");
  });

  it("refuses the local machine while keyless connections are allowed", async () => {
    const e = await refusal(h.machines.revoke("local"));
    expect(e.code).toBe("INVALID_STATE");
    expect(e.fix).toContain("HARNESS_ALLOW_KEYLESS=0");
    expect((await row("local")).revokedAt).toBeNull();
  });

  it.each([
    [undefined, false],
    ["1", false],
    [" 0 ", true],
  ])("HARNESS_ALLOW_KEYLESS=%s decides whether the local machine can be revoked: %s", async (value, can) => {
    vi.stubEnv("HARNESS_ALLOW_KEYLESS", value);
    const other = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    if (can) expect((await other.machines.revoke("local")).machine.revokedAt).toBeInstanceOf(Date);
    else expect((await refusal(other.machines.revoke("local"))).code).toBe("INVALID_STATE");
  });
});

describe("a revoke at the same time as", () => {
  const lockTask = (f: Feature) => holding((tx) => tx.$queryRaw`SELECT "id" FROM "Feature" WHERE "id" = ${f.id} FOR UPDATE`);
  const markRevoked = (id: string) =>
    holding(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Machine" WHERE "id" = ${id} FOR UPDATE`;
      await tx.machine.update({ where: { id }, data: { revokedAt: at, keyHash: null } });
    });

  it("a claim that came first: the task is given back", async () => {
    const { machine } = await h.machines.create("laptop");
    const repo = await makeRepo();
    const f = await makeTask(repo, "F01");
    const session = await makeSession(repo, machine.id, "wt");
    const release = await lockTask(f);
    const claim = h.features.claim(repo, checkoutAt(machine, "wt"), session, "F01").catch((e: unknown) => e);
    await waiting(1);
    const revoke = h.machines.revoke(machine.id);
    await waiting(2);
    await release();
    expect(await claim).not.toBeInstanceOf(Error);
    expect((await revoke).released).toEqual(["F01"]);
    expect(await task(f)).toMatchObject({ state: "not_started", claimMachineId: null });
  });

  it("a claim that came second: the claim is refused", async () => {
    const { machine } = await h.machines.create("laptop");
    const repo = await makeRepo();
    const f = await makeTask(repo, "F01");
    const session = await makeSession(repo, machine.id, "wt");
    const commit = await markRevoked(machine.id);
    const claim = refusal(h.features.claim(repo, checkoutAt(machine, "wt"), session, "F01"));
    await waiting(1);
    await commit();
    expect((await claim).code).toBe("MACHINE_REVOKED");
    expect(await task(f)).toMatchObject({ state: "not_started", claimMachineId: null });
  });

  it("a session being opened: the session is refused", async () => {
    const { machine } = await h.machines.create("laptop");
    const repo = await makeRepo();
    const commit = await markRevoked(machine.id);
    const open = refusal(h.sessions.openOrReuse(repo, checkoutAt(machine, "wt")));
    await waiting(1);
    await commit();
    expect((await open).code).toBe("MACHINE_REVOKED");
    expect(await db.prisma.session.count({ where: { machineId: machine.id } })).toBe(0);
  });

  it("a promotion that came first: the task stays passing", async () => {
    const { machine } = await h.machines.create("laptop");
    const f = await makeTask(await makeRepo(), "F01", held(machine.id, "wt", "active"));
    const commit = await holding((tx) => tx.feature.update({ where: { id: f.id }, data: { state: "passing" } }));
    const revoke = h.machines.revoke(machine.id);
    await waiting(1);
    await commit();
    expect((await revoke).released).toEqual([]);
    expect(await task(f)).toMatchObject({ state: "passing", claimMachineId: machine.id, claimWorktree: "wt" });
  });

  it("a release to blocked that came first: the reason is kept in the note", async () => {
    const { machine } = await h.machines.create("laptop");
    const f = await makeTask(await makeRepo(), "F01", held(machine.id, "wt", "active"));
    const commit = await holding((tx) =>
      tx.feature.update({ where: { id: f.id }, data: { state: "blocked", blockedReason: "no access" } }),
    );
    const revoke = h.machines.revoke(machine.id);
    await waiting(1);
    await commit();
    expect((await revoke).released).toEqual(["F01"]);
    expect((await task(f)).pauseNote).toBe("Released because machine laptop was revoked. Was blocked: no access");
  });
});
