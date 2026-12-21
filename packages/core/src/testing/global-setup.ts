import pg from "pg";
import { testBaseUrl } from "./test-db.js";

/** Vitest globalSetup: make sure the `harness_test` database exists. */
export default async function setup(): Promise<void> {
  const admin = new URL(testBaseUrl());
  const dbName = decodeURIComponent(admin.pathname.slice(1));
  admin.pathname = "/harness";
  admin.search = "";
  const c = new pg.Client({ connectionString: admin.toString() });
  await c.connect();
  try {
    const r = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (r.rowCount === 0) await c.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
  } finally {
    await c.end();
  }
}
