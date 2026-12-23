import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../testing/index.js";
import { KEY_CASES } from "../testing/key-cases.js";

const MIGRATION = fileURLToPath(
  new URL("../../../../prisma/migrations/20261223000000_repo_project_key/migration.sql", import.meta.url),
);

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  await db.dispose();
});

/** Makes a URL (or key) unique per case, before a trailing `.git` and slashes. */
const tag = (s: string, i: number) => s.replace(/(\.git)?\/*$/, (tail) => `-${i}${tail}`);

it("backfills projectKey like remoteProjectKey does, keeping every row", async () => {
  const p = db.prisma;
  // Back to the shape before this migration.
  await p.$executeRawUnsafe(`ALTER TABLE "Repo" DROP COLUMN "projectKey"`);
  await p.$executeRawUnsafe(`DROP INDEX "Repo_rootCommit_idx"`);
  await p.$executeRawUnsafe(`CREATE UNIQUE INDEX "Repo_rootCommit_key" ON "Repo"("rootCommit")`);

  const expected = KEY_CASES.map(([url, key], i) => ({
    id: `id-${String(i).padStart(2, "0")}`,
    remoteUrl: url ? tag(url, i) : url,
    localPath: `d:/R/${i}`,
    projectKey: key ? tag(key, i) : `path:d:/R/${i}`,
  }));
  for (const r of expected) {
    await p.$executeRaw`INSERT INTO "Repo" ("id", "rootCommit", "name", "localPath", "remoteUrl", "updatedAt")
      VALUES (${r.id}, ${`root-${r.id}`}, ${r.id}, ${r.localPath}, ${r.remoteUrl}, now())`;
  }

  const sql = readFileSync(MIGRATION, "utf8").replace(/^--.*$/gm, "");
  for (const statement of sql.split(";").map((s) => s.trim()).filter(Boolean)) await p.$executeRawUnsafe(statement);

  const rows = await p.repo.findMany({
    select: { id: true, remoteUrl: true, localPath: true, projectKey: true },
    orderBy: { id: "asc" },
  });
  expect(rows).toEqual(expected);
});
