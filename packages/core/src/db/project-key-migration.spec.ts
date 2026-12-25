import { afterAll, beforeAll, expect, it } from "vitest";
import { createDbBefore, type MigrationDb } from "../testing/index.js";
import { KEY_CASES } from "../testing/key-cases.js";

let db: MigrationDb;
beforeAll(async () => {
  db = await createDbBefore("20261223000000_repo_project_key");
}, 120_000);
afterAll(async () => {
  await db.dispose();
});

/** Makes a URL (or key) unique per case, before a trailing `.git` and slashes. */
const tag = (s: string, i: number) => s.replace(/(\.git)?\/*$/, (tail) => `-${i}${tail}`);

it("backfills projectKey like remoteProjectKey does, keeping every row", async () => {
  const expected = KEY_CASES.map(([url, key], i) => ({
    id: `id-${String(i).padStart(2, "0")}`,
    remoteUrl: url ? tag(url, i) : url,
    localPath: `d:/R/${i}`,
    projectKey: key ? tag(key, i) : `path:d:/R/${i}`,
  }));
  for (const r of expected) {
    await db.client.query(
      `INSERT INTO "Repo" ("id", "rootCommit", "name", "localPath", "remoteUrl", "updatedAt") VALUES ($1, $2, $1, $3, $4, now())`,
      [r.id, `root-${r.id}`, r.localPath, r.remoteUrl],
    );
  }

  await db.migrate();

  const { rows } = await db.client.query(`SELECT "id", "remoteUrl", "localPath", "projectKey" FROM "Repo" ORDER BY "id"`);
  expect(rows).toEqual(expected);
});
