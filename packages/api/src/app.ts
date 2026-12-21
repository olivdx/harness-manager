import Fastify, { type FastifyInstance } from "fastify";
import { HarnessError, withDbErrors, type Harness } from "@harness/core";
import { registerGlobalRoutes } from "./routes/global.js";
import { registerRepoRoutes } from "./routes/repos.js";

/**
 * Hostnames the API answers to, on any port: loopback, plus the compose service name the
 * dashboard container calls it by. Anything else is refused, so a DNS-rebinding page (a foreign
 * name resolving to 127.0.0.1) cannot read the run output the API serves.
 */
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "harness-api"]);

/** The hostname of a Host header (`name`, `name:port`, `[v6]`, `[v6]:port`, bare `::1`), lowercased; null when malformed. */
function hostnameOf(host: string): string | null {
  const h = host.trim().toLowerCase();
  if (h === "") return null;
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    return rest === "" || /^:\d+$/.test(rest) ? h.slice(1, end) : null;
  }
  const parts = h.split(":");
  if (parts.length === 1) return h;
  if (parts.length === 2) return /^\d+$/.test(parts[1]!) ? parts[0]! : null;
  return h; // unbracketed IPv6 such as ::1
}

export function isAllowedHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = hostnameOf(host);
  return name !== null && ALLOWED_HOSTNAMES.has(name);
}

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
