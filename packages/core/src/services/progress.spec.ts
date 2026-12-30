import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorktreeProgress } from "../git/inspect.js";
import type { FeatureState } from "../generated/prisma/client.js";
import { localOps, type Machine } from "../machine/index.js";
import { createGitRepo, createTestDb, type TestDb } from "../testing/index.js";
import { ProgressService } from "./progress.js";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const ONE: WorktreeProgress = { commits: 1, files: 2, changedMsAgo: 40_000 };
let db: TestDb;
let connected: Machine[] = [];
const services: ProgressService[] = [];

/** A machine that measures with `measure`; everything else is this machine's. */
function machine(id: string, measure: (cwd: string, main: string) => Promise<WorktreeProgress>): Machine {
  return {
    id,
    name: id,
    maxParallelRuns: 1,
    closed: new AbortController().signal,
    ops: { ...localOps(), detectMainBranch: async (_cwd, override) => override ?? "detected", worktreeProgress: measure },
  };
}
function service(local: Machine, opts: ConstructorParameters<typeof ProgressService>[3] = {}): ProgressService {
  const s = new ProgressService({ prisma: db.prisma, databaseUrl: db.url, pid: 1, now: () => NOW }, local, () => connected, opts);
  services.push(s);
  return s;
}
let n = 0;
/** A task held by the worktree `/wt/<n>` of a machine; returns its id and worktree. */
async function held(opts: { state?: FeatureState; machineId?: string; worktree?: string; mainBranch?: string } = {}) {
  n++;
  const worktree = opts.worktree ?? `/wt/${n}`;
  const key = randomUUID();
  const repo = await db.prisma.repo.create({
    data: { projectKey: key, rootCommit: key, name: key, mainBranch: opts.mainBranch ?? null },
  });
  const f = await db.prisma.feature.create({
    data: {
      repoId: repo.id, key: `F${n}`, behavior: "b", verification: "true", state: opts.state ?? "active",
      claimMachineId: opts.machineId ?? "local", claimWorktree: worktree, claimBranch: "b",
    },
  });
  return { id: f.id, worktree };
}

beforeAll(async () => {
  db = await createTestDb();
  await db.prisma.machine.create({ data: { id: "laptop", name: "laptop" } });
}, 120_000);
afterEach(async () => {
  for (const s of services.splice(0)) s.stop();
  connected = [];
  await db.prisma.feature.deleteMany();
});
afterAll(async () => {
  await db.dispose();
});

describe("ProgressService", () => {
  it("measures a real worktree on this machine", async () => {
    const g = await createGitRepo();
    try {
      const wt = await g.worktree("feat/x");
      writeFileSync(path.join(wt, "new.txt"), "x");
      const f = await held({ worktree: wt });
      const s = service({ ...machine("local", async () => ONE), ops: localOps() });
      expect(s.of(f.id)).toBeNull();
      await s.sweep();
      expect(s.of(f.id)).toEqual({ commits: 0, files: 1, changedAt: expect.any(Date) });
    } finally {
      await g.dispose();
    }
  });

  it("dates the last change by this server's clock and compares with the repo's main branch", async () => {
    const measure = vi.fn(async () => ONE);
    const [a, b] = [await held({ mainBranch: "trunk" }), await held()];
    const s = service(machine("local", measure));
    await s.sweep();
    expect(s.of(a.id)).toEqual({ commits: 1, files: 2, changedAt: new Date(NOW.getTime() - 40_000) });
    expect(measure).toHaveBeenCalledWith(a.worktree, "trunk");
    expect(measure).toHaveBeenCalledWith(b.worktree, "detected");
  });

  it("measures only active tasks, and forgets one that is no longer active", async () => {
    const active = await held();
    const others = [await held({ state: "blocked" }), await held({ state: "passing" }), await held({ state: "merged" })];
    const s = service(machine("local", async () => ONE));
    await s.sweep();
    expect(s.of(active.id)).not.toBeNull();
    for (const o of others) expect(s.of(o.id)).toBeNull();
    await db.prisma.feature.update({ where: { id: active.id }, data: { state: "blocked" } });
    await s.sweep();
    expect(s.of(active.id)).toBeNull();
  });

  it("asks the machine that has the worktree, and knows nothing while it is not connected", async () => {
    const f = await held({ machineId: "laptop" });
    const local = vi.fn(async () => ONE);
    const s = service(machine("local", local));
    connected = [machine("laptop", async () => ({ commits: 7, files: 8, changedMsAgo: null }))];
    await s.sweep();
    expect(s.of(f.id)).toEqual({ commits: 7, files: 8, changedAt: null });
    connected = [];
    await s.sweep();
    expect(s.of(f.id)).toBeNull();
    expect(local).not.toHaveBeenCalled();
  });

  it("drops the numbers of a worktree that fails, and still measures the others", async () => {
    const [bad, good] = [await held(), await held()];
    let broken = false;
    const s = service(
      machine("local", async (cwd) => {
        if (broken && cwd === bad.worktree) throw new Error("gone");
        return ONE;
      }),
    );
    await s.sweep();
    expect(s.of(bad.id)).not.toBeNull();
    broken = true;
    await s.sweep();
    expect(s.of(bad.id)).toBeNull();
    expect(s.of(good.id)).not.toBeNull();
  });

  it("gives up on a worktree that hangs and does not ask it again until it answers", async () => {
    const [stuck, good] = [await held(), await held()];
    let answer!: (p: WorktreeProgress) => void;
    const asked: string[] = [];
    const s = service(
      machine("local", (cwd) => {
        asked.push(cwd);
        return cwd === stuck.worktree ? new Promise((r) => (answer = r)) : Promise.resolve(ONE);
      }),
      { timeoutMs: 50, parallel: 1 },
    );
    await s.sweep();
    await s.sweep();
    expect(asked.filter((c) => c === stuck.worktree)).toHaveLength(1);
    expect(asked.filter((c) => c === good.worktree)).toHaveLength(2);
    expect(s.of(good.id)).not.toBeNull();
    answer(ONE);
    await new Promise((r) => setImmediate(r));
    expect(s.of(stuck.id), "a late answer is old").toBeNull();
    await s.sweep();
    expect(asked.filter((c) => c === stuck.worktree)).toHaveLength(2);
  });

  it("measures no more worktrees at once than it may", async () => {
    for (let i = 0; i < 6; i++) await held();
    let now = 0;
    let most = 0;
    const s = service(
      machine("local", async () => {
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 10));
        now--;
        return ONE;
      }),
      { parallel: 2 },
    );
    await s.sweep();
    expect(most).toBe(2);
  });

  it("sweeps at once and then regularly between start and stop", async () => {
    const f = await held();
    const measure = vi.fn(async () => ONE);
    const s = service(machine("local", measure), { everyMs: 20 });
    s.start();
    await vi.waitFor(() => expect(measure.mock.calls.length).toBeGreaterThan(2), { timeout: 5000 });
    expect(s.of(f.id)).not.toBeNull();
    s.stop();
    await s.sweep();
    const calls = measure.mock.calls.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(measure.mock.calls.length).toBe(calls);
  });
});
