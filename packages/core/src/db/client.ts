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
