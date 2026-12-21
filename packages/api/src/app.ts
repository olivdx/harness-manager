import Fastify, { type FastifyInstance } from "fastify";
import { HarnessError, withDbErrors, type Harness } from "@harness/core";
import { registerGlobalRoutes } from "./routes/global.js";
import { registerRepoRoutes } from "./routes/repos.js";

/** Read-only REST API over `harness.read`. Every route is GET. */
export async function buildApp(harness: Harness): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  // Never leak stack traces or SQL: database outages are 503, anything else is a bare 500.
  app.setErrorHandler(async (err, req, reply) => {
    const e = err as { statusCode?: number };
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: "bad request" });
    }
    const mapped = await withDbErrors(() => Promise.reject(err)).catch((x: unknown) => x);
    if (mapped instanceof HarnessError && mapped.code === "DB_UNAVAILABLE") {
      return reply.code(503).send({ error: "database unavailable" });
    }
    req.log.error(err);
    return reply.code(500).send({ error: "internal error" });
  });

  registerGlobalRoutes(app, harness);
  registerRepoRoutes(app, harness);
  return app;
}
