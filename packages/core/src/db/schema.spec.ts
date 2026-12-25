import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../testing/index.js";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.dispose();
});

const repoData = (rootCommit: string) => ({ projectKey: rootCommit, rootCommit, name: `repo-${rootCommit}` });
const sessionData = (repoId: string, worktreePath: string) => ({
  repoId,
  machineId: "local",
  worktreePath,
  branch: "main",
  startCommit: "abc123",
  pid: 1,
});
const featureData = (repoId: string, key: string) => ({
  repoId,
  key,
  behavior: `behavior ${key}`,
  verification: "true",
});

describe("schema", () => {
  it("isolates schemas per test db", async () => {
    const other = await createTestDb();
    try {
      await db.prisma.repo.create({ data: repoData("aaa") });
      expect(await other.prisma.repo.count()).toBe(0);
    } finally {
      await other.dispose();
    }
  });

  it("resolves unqualified raw SQL inside the test schema", async () => {
    const own = await createTestDb();
    try {
      await own.prisma.repo.create({ data: repoData("raw") });
      const rows = await own.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Repo"`;
      expect(rows[0]?.n).toBe(1);
    } finally {
      await own.dispose();
    }
  });

  it("rejects a second open session for the same worktree", async () => {
    const repo = await db.prisma.repo.create({ data: repoData("bbb") });
    await db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") });
    // P2002 meta (observed): { modelName: "Session", driverAdapterError.cause: { kind: "UniqueConstraintViolation",
    // originalCode: "23505", constraint: { fields: ["\"machineId\"", "\"worktreePath\""] } } } -- fields are quoted column names.
    await expect(db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") })).rejects.toMatchObject({
      code: "P2002",
    });
    await db.prisma.session.create({ data: { ...sessionData(repo.id, "d:/w/a"), status: "clean" } });
  });

  it("rejects a second active/blocked claim for the same worktree", async () => {
    const repo = await db.prisma.repo.create({ data: repoData("ccc") });
    const wt = "d:/w/a";
    // P2002 meta (observed): { modelName: "Feature", driverAdapterError.cause: { kind: "UniqueConstraintViolation",
    // originalCode: "23505", constraint: { fields: ["\"claimMachineId\"", "\"claimWorktree\""] } } } -- note: no meta.target.
    await db.prisma.feature.create({ data: { ...featureData(repo.id, "F01"), state: "active", claimMachineId: "local", claimWorktree: wt } });
    await expect(
      db.prisma.feature.create({ data: { ...featureData(repo.id, "F02"), state: "blocked", claimMachineId: "local", claimWorktree: wt } }),
    ).rejects.toMatchObject({ code: "P2002" });
    await db.prisma.feature.create({ data: { ...featureData(repo.id, "F03"), state: "passing", claimMachineId: "local", claimWorktree: wt } });
  });
});
