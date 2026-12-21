import { HarnessError } from "../errors.js";
import { PrismaClient } from "../generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import type pg from "pg";

export const DEFAULT_DATABASE_URL = "postgresql://harness:harness@localhost:5434/harness";

let client: PrismaClient | undefined;

/** Splits the `?schema=` param off a database URL; `connectionString` is safe to hand to `pg`. */
export function splitDatabaseUrl(url: string): { connectionString: string; schema: string | undefined } {
  const parsed = new URL(url);
  const schema = parsed.searchParams.get("schema") ?? undefined;
  parsed.searchParams.delete("schema");
  if (schema !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
    throw new Error(`Invalid Postgres schema name in database URL: ${JSON.stringify(schema)}`);
  }
  return { connectionString: parsed.toString(), schema };
}

function createClient(url: string): PrismaClient {
  const { connectionString, schema } = splitDatabaseUrl(url);
  // The adapter's `schema` only qualifies Prisma's generated SQL; search_path makes raw SQL resolve there too.
  const config: pg.PoolConfig = { connectionString };
  if (schema) config.options = `-c search_path=${schema}`;
  const adapter = new PrismaPg(config, schema ? { schema } : undefined);
  return new PrismaClient({ adapter });
}

/** Lazy singleton when no URL is given; an explicit URL always builds a fresh client (tests). */
export function getPrisma(databaseUrl?: string): PrismaClient {
  if (databaseUrl) {
    return createClient(databaseUrl);
  }
  if (!client) {
    client = createClient(process.env.HARNESS_DATABASE_URL ?? DEFAULT_DATABASE_URL);
  }
  return client;
}

function maskDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return url.replace(/:\/\/([^:@/]*):[^@/]*@/, "://$1:***@");
  }
}

function isConnectionError(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e: unknown = err; typeof e === "object" && e !== null && !seen.has(e); e = (e as { cause?: unknown }).cause) {
    seen.add(e);
    const { code, name, message } = e as { code?: unknown; name?: unknown; message?: unknown };
    if (code === "ECONNREFUSED" || code === "P1001") return true;
    if (name === "DriverAdapterError" && typeof message === "string" && /ECONNREFUSED|connect/i.test(message)) return true;
    if (typeof message === "string" && /ECONNREFUSED/.test(message)) return true;
  }
  return false;
}

/** Maps database connection failures to a HarnessError(DB_UNAVAILABLE); everything else passes through unchanged. */
export async function withDbErrors<T>(fn: () => Promise<T>, databaseUrl?: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HarnessError || !isConnectionError(err)) throw err;
    const url = databaseUrl ?? process.env.HARNESS_DATABASE_URL ?? DEFAULT_DATABASE_URL;
    throw new HarnessError({
      code: "DB_UNAVAILABLE",
      error: "The harness database is not reachable.",
      why: `Could not connect to ${maskDatabaseUrl(url)}.`,
      fix: "Start it with `docker compose up -d harness-postgres`, then retry.",
    });
  }
}
