import "dotenv/config";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { getPrisma } from "../db/client.js";
import type { PrismaClient } from "../generated/prisma/client.js";

export interface TestDb {
  prisma: PrismaClient;
  url: string;
  dispose(): Promise<void>;
}

/** Per test file: the files run at the same time share the 100 connections of one Postgres. */
const MAX_CONNECTIONS = 6;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const PRISMA_CLI = path.join(REPO_ROOT, "node_modules/prisma/build/index.js");

export function testBaseUrl(): string {
  return process.env.HARNESS_TEST_DATABASE_URL ?? "postgresql://harness:harness@localhost:5434/harness_test";
}

function migrateDeploy(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PRISMA_CLI, "migrate", "deploy"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HARNESS_DATABASE_URL: url,
        // The schema is new and unique per call, so the database-wide advisory lock only serializes test files.
        PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: "1",
        CHECKPOINT_DISABLE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`prisma migrate deploy failed (${code}):\n${out}`)),
    );
  });
}

function newSchema(): string {
  return `t_${process.pid}_${randomBytes(4).toString("hex")}`;
}

/** A plain connection to the test database, with `schema` as its search path. */
async function connect(schema?: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: testBaseUrl(), ...(schema ? { options: `-c search_path=${schema}` } : {}) });
  await c.connect();
  return c;
}

async function dropSchema(schema: string): Promise<void> {
  const c = await connect();
  try {
    await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await c.end();
  }
}

/** Creates an isolated Postgres schema in the test database with all migrations applied. */
export async function createTestDb(): Promise<TestDb> {
  const schema = newSchema();
  const base = new URL(testBaseUrl());
  base.searchParams.set("schema", schema);
  const url = base.toString();
  await migrateDeploy(url);
  const prisma = getPrisma(url, MAX_CONNECTIONS);
  return {
    prisma,
    url,
    async dispose() {
      await prisma.$disconnect();
      await dropSchema(schema);
    },
  };
}

/** A schema as it was before one migration. The Prisma client does not fit it: use raw SQL. */
export interface MigrationDb {
  client: pg.Client;
  /**
   * Applies the migration the way `prisma migrate deploy` does: statement by statement, up to the first
   * error. Only a file with its own BEGIN and COMMIT is atomic.
   */
  migrate(): Promise<void>;
  dispose(): Promise<void>;
}

/** For the test of `migration` (its folder name): every earlier migration is applied, it and later ones are not. */
export async function createDbBefore(migration: string): Promise<MigrationDb> {
  const dir = path.join(REPO_ROOT, "prisma/migrations");
  const all = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  if (!all.includes(migration)) throw new Error(`no migration ${migration}`);
  const schema = newSchema();
  const client = await connect(schema);
  const apply = async (name: string) => {
    const sql = (await fs.readFile(path.join(dir, name, "migration.sql"), "utf8")).replace(/^\s*--.*$/gm, "");
    try {
      for (const statement of sql.split(";").map((s) => s.trim()).filter(Boolean)) await client.query(statement);
    } catch (e) {
      // What losing Prisma's connection does; without an open transaction it only warns.
      await client.query("ROLLBACK");
      throw e;
    }
  };
  const dispose = async () => {
    await client.end();
    await dropSchema(schema);
  };
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    for (const name of all.slice(0, all.indexOf(migration))) await apply(name);
  } catch (e) {
    await dispose();
    throw e;
  }
  return { client, migrate: () => apply(migration), dispose };
}
