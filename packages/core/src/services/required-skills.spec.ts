import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../testing/index.js";
import { assertInstalled, checkLoaded, skillKeys } from "./required-skills.js";

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
  const source = await db.prisma.skillSource.create({
    data: { name: "kit", url: "https://github.com/acme/kit", owner: "acme", repo: "kit", ref: "main", path: "skills" },
  });
  for (const name of ["alpha", "beta", "gamma"]) {
    await db.prisma.skill.create({
      data: { sourceId: source.id, key: `kit:${name}`, dir: name, name, description: name, body: "", commitSha: "c", treeSha: "t" },
    });
  }
}, 120_000);
afterAll(() => db.dispose());

async function session(repoId: string, worktreePath: string) {
  return db.prisma.session.create({ data: { repoId, machineId: "local", worktreePath, branch: "b", startCommit: "c", pid: 1 } });
}

const load = (sessionId: string, name: string, ok = true) =>
  db.prisma.sessionEvent.create({ data: { sessionId, kind: "tool_call", name: "harness_get_skill", input: { name }, ok } });

describe("skillKeys", () => {
  it("keeps unique strings in order", () => {
    expect(skillKeys(["b:b", "a:b", "b:b", 1])).toEqual(["b:b", "a:b"]);
    expect(skillKeys(null)).toEqual([]);
  });
});

describe("assertInstalled", () => {
  it("accepts installed skills and an empty list", async () => {
    await assertInstalled(db.prisma, ["kit:alpha", "kit:beta"]);
    await assertInstalled(db.prisma, []);
  });

  it("names the missing skill and a similar one", async () => {
    await expect(assertInstalled(db.prisma, ["kit:alpha", "x:beta"])).rejects.toMatchObject({
      code: "NOT_FOUND",
      error: expect.stringContaining("x:beta"),
      fix: expect.stringContaining("kit:beta"),
    });
  });
});

describe("checkLoaded", () => {
  it("counts only successful loads of this session", async () => {
    const repo = await db.prisma.repo.create({ data: { projectKey: "k", rootCommit: "c", name: "r" } });
    const mine = await session(repo.id, "w1");
    const other = await session(repo.id, "w2");
    await load(mine.id, "kit:alpha");
    await load(mine.id, "kit:beta", false);
    await load(other.id, "kit:gamma");
    expect(await checkLoaded(db.prisma, mine.id, ["kit:alpha", "kit:beta", "kit:gamma", "kit:gone"])).toEqual({
      missing: ["kit:beta", "kit:gamma"],
      uninstalled: ["kit:gone"],
    });
    expect(await checkLoaded(db.prisma, mine.id, [])).toEqual({ missing: [], uninstalled: [] });
  });
});
