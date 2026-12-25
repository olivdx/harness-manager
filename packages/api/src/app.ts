import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { HarnessError, isAllowedHost, withDbErrors, type Harness } from "@harness/core";
import { registerGlobalRoutes } from "./routes/global.js";
import { registerMachineRoutes } from "./routes/machines.js";
import { registerRepoRoutes } from "./routes/repos.js";
import { registerSecretRoutes } from "./routes/secrets.js";
import { registerSkillRoutes } from "./routes/skills.js";
import { sendHarnessError } from "./routes/write-guard.js";

/** Drops the userinfo (user:password@) of any URL in a log line: connection strings never reach the log. */
function redactUrls(text: string): string {
  // Greedy up to the authority's last "@", so a password containing "@" is dropped whole.
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, "$1***@");
}

export interface BuildAppOptions {
  /** Fastify server options, merged over `{ logger: false }` (the host server sets its timeouts here). */
  fastify?: FastifyServerOptions;
}

/** REST API over the harness. Read routes are GET; the only write routes are `/skills/*`, `/secrets` and `/machines`. */
export async function buildApp(harness: Harness, opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  // Fastify's logger stays off (no per-request lines); unexpected 500s are written to stderr below.
  const app = Fastify({ logger: false, ...opts.fastify });

  app.addHook("onRequest", async (req, reply) => {
    if (!isAllowedHost(req.headers.host)) return reply.code(403).send({ error: "forbidden host" });
  });

  // Never leak stack traces or SQL: database outages are 503, anything else is a bare 500.
  app.setErrorHandler(async (err, req, reply) => {
    const e = err as { statusCode?: number };
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: "bad request" });
    }
    if (sendHarnessError(err, reply)) return reply;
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
  await registerSkillRoutes(app, harness);
  await registerSecretRoutes(app, harness);
  await registerMachineRoutes(app, harness);
  return app;
}
