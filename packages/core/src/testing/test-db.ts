import "dotenv/config";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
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

/** Creates an isolated Postgres schema in the test database with all migrations applied. */
export async function createTestDb(): Promise<TestDb> {
  const schema = `t_${process.pid}_${randomBytes(4).toString("hex")}`;
  const base = new URL(testBaseUrl());
  base.searchParams.set("schema", schema);
  const url = base.toString();
  await migrateDeploy(url);
  const prisma = getPrisma(url);
  return {
    prisma,
    url,
    async dispose() {
      await prisma.$disconnect();
      const plain = new URL(url);
      plain.searchParams.delete("schema");
      const c = new pg.Client({ connectionString: plain.toString() });
      await c.connect();
      try {
        await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await c.end();
      }
    },
  };
}
