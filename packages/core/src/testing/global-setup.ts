import os from "node:os";
import path from "node:path";
import pg from "pg";
import { testBaseUrl } from "./test-db.js";

/**
 * Vitest globalSetup: make sure the `harness_test` database exists, and point the default secret key and the
 * default skills folder at paths that do not exist, so that no test uses the real ones: a plug that connects to
 * a test database loses every skill that database does not have. Test workers inherit this environment.
 */
export default async function setup(): Promise<void> {
  process.env.HARNESS_SECRET_KEY_FILE = path.join(os.tmpdir(), `hm-test-no-key-${process.pid}`, "secret.key");
  process.env.HARNESS_SKILLS_DIR = path.join(os.tmpdir(), `hm-test-skills-${process.pid}`);
  // Empty counts as unset, and keeps the value in the checkout's .env (loaded by test-db) out of the tests.
  process.env.HARNESS_ALLOW_KEYLESS = "";
  const admin = new URL(testBaseUrl());
  const dbName = decodeURIComponent(admin.pathname.slice(1));
  const hostPort = admin.host;
  admin.pathname = "/postgres";
  admin.search = "";
  const c = new pg.Client({ connectionString: admin.toString() });
  try {
    await c.connect();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ECONNREFUSED") {
      throw new Error(
        `Cannot reach Postgres at ${hostPort} (ECONNREFUSED). Start it with: docker compose up -d harness-postgres`,
        { cause: e },
      );
    }
    throw e;
  }
  try {
    const r = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (r.rowCount === 0) {
      try {
        await c.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
      } catch (e) {
        // A concurrent creator won the race.
        const code = (e as { code?: string }).code;
        if (code !== "42P04" && code !== "23505") throw e;
      }
    }
  } finally {
    await c.end();
  }
}
