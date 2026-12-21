import type { PrismaClient } from "./generated/prisma/client.js";

export interface HarnessDeps {
  prisma: PrismaClient;
  databaseUrl: string;
  pid: number;
  maxParallelRuns: number;
  now: () => Date;
}
