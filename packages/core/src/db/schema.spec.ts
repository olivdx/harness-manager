import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../testing/index.js";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.dispose();
});

const repoData = (rootCommit: string) => ({ rootCommit, name: `repo-${rootCommit}`, localPath: `d:/r/${rootCommit}` });
const sessionData = (repoId: string, worktreePath: string) => ({
  repoId,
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
    await db.prisma.repo.create({ data: repoData("aaa") });
    expect(await other.prisma.repo.count()).toBe(0);
    await other.dispose();
  });

  it("rejects a second open session for the same worktree", async () => {
    const repo = await db.prisma.repo.create({ data: repoData("bbb") });
    await db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") });
    await expect(db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") })).rejects.toThrow();
    await db.prisma.session.create({ data: { ...sessionData(repo.id, "d:/w/a"), status: "clean" } });
  });

  it("rejects a second active/blocked claim for the same worktree", async () => {
    const repo = await db.prisma.repo.create({ data: repoData("ccc") });
    const wt = "d:/w/a";
    await db.prisma.feature.create({ data: { ...featureData(repo.id, "F01"), state: "active", claimWorktree: wt } });
    await expect(
      db.prisma.feature.create({ data: { ...featureData(repo.id, "F02"), state: "blocked", claimWorktree: wt } }),
    ).rejects.toThrow();
    await db.prisma.feature.create({ data: { ...featureData(repo.id, "F03"), state: "passing", claimWorktree: wt } });
  });
});
