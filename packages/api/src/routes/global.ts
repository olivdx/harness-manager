import type { FastifyInstance } from "fastify";
import type { Harness } from "@harness/core";

const HEALTH_TIMEOUT_MS = 2000;

async function dbReachable(harness: Harness): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("db check timed out")), HEALTH_TIMEOUT_MS);
    });
    await Promise.race([harness.prisma.$queryRaw`SELECT 1`, timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function registerGlobalRoutes(app: FastifyInstance, harness: Harness): void {
  // Always 200: the API being up is distinct from the database being up.
  app.get("/health", async () => ({ ok: true, db: await dbReachable(harness) }));

  app.get("/live", async () => harness.read.live());

  app.get<{ Params: { id: string } }>("/sessions/:id", async (req, reply) => {
    const s = await harness.read.session(req.params.id);
    return s ?? reply.code(404).send({ error: "session not found" });
  });

  app.get<{ Params: { id: string } }>("/runs/:id", async (req, reply) => {
    const r = await harness.read.run(req.params.id);
    return r ?? reply.code(404).send({ error: "run not found" });
  });

  app.get<{ Params: { id: string } }>("/features/:id/timeline", async (req, reply) => {
    const f = await harness.prisma.feature.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!f) return reply.code(404).send({ error: "feature not found" });
    return harness.read.featureTimeline(f.id);
  });
}
