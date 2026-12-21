import { createHarness, DEFAULT_DATABASE_URL, getPrisma } from "@harness/core";
import { buildApp } from "./app.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.HARNESS_DATABASE_URL || DEFAULT_DATABASE_URL;
  const prisma = getPrisma(databaseUrl);
  const harness = createHarness({ prisma, databaseUrl });
  const app = await buildApp(harness);
  const port = Number(process.env.PORT ?? 4000);
  // Loopback by default; containers set HOST=0.0.0.0 so sibling services can reach the API.
  const host = process.env.HOST ?? "127.0.0.1";

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
      await harness.shutdown();
      await prisma.$disconnect();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await app.listen({ port, host });
  process.stderr.write(`harness-api listening on http://${host}:${port}\n`);
}

main().catch((err) => {
  process.stderr.write(`harness-api fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
