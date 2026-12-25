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

function createClient(url: string, maxConnections?: number): PrismaClient {
  const { connectionString, schema } = splitDatabaseUrl(url);
  // The adapter's `schema` only qualifies Prisma's generated SQL; search_path makes raw SQL resolve there too.
  const config: pg.PoolConfig = { connectionString, ...(maxConnections ? { max: maxConnections } : {}) };
  if (schema) config.options = `-c search_path=${schema}`;
  const adapter = new PrismaPg(config, schema ? { schema } : undefined);
  return new PrismaClient({ adapter });
}

/** Lazy singleton when no URL is given; an explicit URL always builds a fresh client. `maxConnections`: pg's default is 10. */
export function getPrisma(databaseUrl?: string, maxConnections?: number): PrismaClient {
  if (databaseUrl) {
    return createClient(databaseUrl, maxConnections);
  }
  if (!client) {
    client = createClient(process.env.HARNESS_DATABASE_URL ?? DEFAULT_DATABASE_URL);
  }
  return client;
}

/** Hides credentials in a database URL for messages and logs, also for URLs `new URL` cannot parse. */
export function maskDatabaseUrl(url: string): string {
  const scheme = url.indexOf("://");
  const at = url.lastIndexOf("@");
  const hasUserinfo = scheme >= 0 && at > scheme;
  // A password containing / ? # makes the parser pick the wrong authority (and maybe succeed), so
  // trust it only when the userinfo is unambiguous.
  if (!hasUserinfo || !/[/?#]/.test(url.slice(scheme + 3, at))) {
    try {
      const u = new URL(url);
      if (u.password) u.password = "***";
      if (u.searchParams.has("password")) u.searchParams.set("password", "***");
      return u.toString();
    } catch {
      // fall through to the string redaction
    }
  }
  const out = hasUserinfo ? `${url.slice(0, scheme + 3)}***${url.slice(at)}` : url;
  return out.replace(/([?&]password=)[^&#]*/gi, "$1***");
}

/** Node/pg socket errors, Prisma connection errors, and Postgres shutdown SQLSTATEs. */
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "P1001", // can't reach database server
  "P1002", // server reached but timed out
  "P1008", // operations timed out
  "P1017", // server closed the connection
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
]);
/** SQLSTATE class 08: connection exception. */
const CONNECTION_SQLSTATE = /^08[0-9A-Z]{3}$/;
/** Kinds @prisma/adapter-pg maps socket errors to. */
const CONNECTION_KINDS = new Set(["DatabaseNotReachable", "ConnectionClosed", "SocketTimeout"]);
const CONNECTION_MESSAGE = /connection (refused|terminated|closed|timeout)|could not connect/i;
const AUTH_CODES = new Set(["P1000", "28P01", "28000"]);
const AUTH_KINDS = new Set(["AuthenticationFailed", "DatabaseAccessDenied"]);

type DbFailure = "auth" | "connection" | null;

/** Walks the error, its `cause` chain and Prisma's `meta.driverAdapterError`, matching codes rather than words. */
function classifyDbError(err: unknown): DbFailure {
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  let found: DbFailure = null;
  while (queue.length > 0) {
    const e = queue.shift();
    if (typeof e !== "object" || e === null || seen.has(e)) continue;
    seen.add(e);
    const { code, originalCode, kind, message, cause, meta } = e as {
      code?: unknown;
      originalCode?: unknown;
      kind?: unknown;
      message?: unknown;
      cause?: unknown;
      meta?: { driverAdapterError?: unknown };
    };
    const codes = [code, originalCode].filter((c): c is string => typeof c === "string");
    if (codes.some((c) => AUTH_CODES.has(c)) || (typeof kind === "string" && AUTH_KINDS.has(kind))) return "auth";
    if (
      codes.some((c) => CONNECTION_CODES.has(c) || CONNECTION_SQLSTATE.test(c)) ||
      (typeof kind === "string" && CONNECTION_KINDS.has(kind)) ||
      (typeof message === "string" && CONNECTION_MESSAGE.test(message))
    ) {
      found = "connection";
    }
    queue.push(cause, meta?.driverAdapterError);
  }
  return found;
}

/**
 * Maps database connection and authentication failures to a HarnessError(DB_UNAVAILABLE); everything
 * else passes through unchanged.
 */
export async function withDbErrors<T>(fn: () => Promise<T>, databaseUrl?: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HarnessError) throw err;
    const failure = classifyDbError(err);
    if (failure === null) throw err;
    const url = maskDatabaseUrl(databaseUrl ?? process.env.HARNESS_DATABASE_URL ?? DEFAULT_DATABASE_URL);
    if (failure === "auth") {
      throw new HarnessError({
        code: "DB_UNAVAILABLE",
        error: "The harness database rejected the login.",
        why: `Authentication failed for ${url}.`,
        fix: "Check the HARNESS_DATABASE_URL credentials in the harness-manager .env, then retry.",
      });
    }
    throw new HarnessError({
      code: "DB_UNAVAILABLE",
      error: "The harness database is not reachable.",
      why: `Could not connect to ${url}.`,
      fix: "Start it with `docker compose up -d harness-postgres`, then retry.",
    });
  }
}
