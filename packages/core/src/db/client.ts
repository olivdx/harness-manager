import { PrismaClient } from "../generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";

export const DEFAULT_DATABASE_URL = "postgresql://harness:harness@localhost:5434/harness";

let client: PrismaClient | undefined;

function createClient(url: string): PrismaClient {
  const parsed = new URL(url);
  const schema = parsed.searchParams.get("schema") ?? undefined;
  parsed.searchParams.delete("schema");
  const adapter = new PrismaPg({ connectionString: parsed.toString() }, schema ? { schema } : undefined);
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
