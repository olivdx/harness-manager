import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createTestDb, type TestDb } from "../testing/index.js";
import { splitDatabaseUrl } from "../db/client.js";
import { acquireSlot, type Slot, type SlotRequest } from "./queue.js";

const POLL = 25;
const WAIT = 300;

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.dispose();
});

const held: Slot[] = [];
async function take(req: Partial<SlotRequest> & { worktreePath: string }, url = db.url): Promise<Slot> {
  const slot = await acquireSlot(url, { repoId: "r1", exclusive: false, maxParallel: 1, pollMs: POLL, ...req });
  held.push(slot);
  return slot;
}

/** True if the promise settles within WAIT ms. */
async function settlesSoon<T>(p: Promise<T>): Promise<boolean> {
  const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), WAIT));
  return (await Promise.race([p.then(() => "done" as const), timer])) === "done";
}

async function releaseAll(): Promise<void> {
  await Promise.all(held.splice(0).map((s) => s.release()));
}

describe("acquireSlot", () => {
  it("maxParallel 1: second acquire resolves only after the first release", async () => {
    try {
      const a = await take({ worktreePath: "/wt/a" });
      const pending = take({ worktreePath: "/wt/b" });
      expect(await settlesSoon(pending)).toBe(false);
      await a.release();
      expect(await settlesSoon(pending)).toBe(true);
    } finally {
      await releaseAll();
    }
  });

  it("same worktree is serialized even with maxParallel 4", async () => {
    try {
      const a = await take({ worktreePath: "/wt/same", maxParallel: 4 });
      const pending = take({ worktreePath: "/wt/same", maxParallel: 4 });
      expect(await settlesSoon(pending)).toBe(false);
      await a.release();
      expect(await settlesSoon(pending)).toBe(true);
    } finally {
      await releaseAll();
    }
  });

  it("different worktrees with maxParallel 2 acquire together", async () => {
    try {
      const [a, b] = await Promise.all([
        take({ worktreePath: "/wt/x", maxParallel: 2 }),
        take({ worktreePath: "/wt/y", maxParallel: 2 }),
      ]);
      expect(a.backendPid).not.toBe(b.backendPid);
    } finally {
      await releaseAll();
    }
  });

  it("exclusive waits for a held shared slot and blocks new shared ones", async () => {
    try {
      const shared = await take({ worktreePath: "/wt/s1", maxParallel: 4 });
      const excl = take({ worktreePath: "/wt/e", maxParallel: 4, exclusive: true });
      expect(await settlesSoon(excl)).toBe(false);
      await shared.release();
      const exclSlot = await excl;
      const another = take({ worktreePath: "/wt/s2", maxParallel: 4 });
      expect(await settlesSoon(another)).toBe(false);
      await exclSlot.release();
      expect(await settlesSoon(another)).toBe(true);
    } finally {
      await releaseAll();
    }
  });

  it("a crashed holder (backend terminated) frees the slot", async () => {
    const admin = new pg.Client({ connectionString: splitDatabaseUrl(db.url).connectionString });
    await admin.connect();
    try {
      const a = await take({ worktreePath: "/wt/crash" });
      const pending = take({ worktreePath: "/wt/crash2" });
      expect(await settlesSoon(pending)).toBe(false);
      await admin.query("SELECT pg_terminate_backend($1)", [a.backendPid]);
      expect(await settlesSoon(pending)).toBe(true);
    } finally {
      await admin.end();
      await releaseAll();
    }
  });

  it("release is idempotent", async () => {
    const a = await take({ worktreePath: "/wt/idem" });
    await a.release();
    await a.release();
  });

  it("different ?schema= namespaces do not block each other", async () => {
    try {
      const base = splitDatabaseUrl(db.url).connectionString;
      const sep = base.includes("?") ? "&" : "?";
      const [a, b] = await Promise.all([
        take({ worktreePath: "/wt/ns" }, `${base}${sep}schema=ns_one`),
        take({ worktreePath: "/wt/ns" }, `${base}${sep}schema=ns_two`),
      ]);
      expect(a.backendPid).not.toBe(b.backendPid);
    } finally {
      await releaseAll();
    }
  });

  it("rejects when the connection cannot be established", async () => {
    await expect(
      acquireSlot("postgresql://nobody:x@127.0.0.1:1/none", {
        repoId: "r",
        worktreePath: "/w",
        exclusive: false,
        maxParallel: 1,
        pollMs: POLL,
      }),
    ).rejects.toThrow();
  });
});
