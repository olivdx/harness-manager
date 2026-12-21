import Fastify, { type FastifyInstance } from "fastify";
import { HarnessError, isAllowedHost, withDbErrors, type Harness } from "@harness/core";
import { registerGlobalRoutes } from "./routes/global.js";
import { registerRepoRoutes } from "./routes/repos.js";

/** Drops the userinfo (user:password@) of any URL in a log line: connection strings never reach the log. */
function redactUrls(text: string): string {
  // Greedy up to the authority's last "@", so a password containing "@" is dropped whole.
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, "$1***@");
}

/** Read-only REST API over `harness.read`. Every route is GET. */
export async function buildApp(harness: Harness): Promise<FastifyInstance> {
  // Fastify's logger stays off (no per-request lines); unexpected 500s are written to stderr below.
  const app = Fastify({ logger: false });

  app.addHook("onRequest", async (req, reply) => {
    if (!isAllowedHost(req.headers.host)) return reply.code(403).send({ error: "forbidden host" });
  });

  // Never leak stack traces or SQL: database outages are 503, anything else is a bare 500.
  app.setErrorHandler(async (err, req, reply) => {
    const e = err as { statusCode?: number };
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: "bad request" });
    }
    const mapped = await withDbErrors(() => Promise.reject(err)).catch((x: unknown) => x);
    if (mapped instanceof HarnessError && mapped.code === "DB_UNAVAILABLE") {
      // Expected while Postgres is down (the dashboard polls every 3 s): not logged.
      return reply.code(503).send({ error: "database unavailable" });
    }
    const detail = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
    process.stderr.write(redactUrls(`harness-api: ${req.method} ${req.url} → 500: ${detail}`) + "\n");
    return reply.code(500).send({ error: "internal error" });
  });

  registerGlobalRoutes(app, harness);
  registerRepoRoutes(app, harness);
  return app;
}
