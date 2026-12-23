import type { FastifyReply, FastifyRequest } from "fastify";
import { HarnessError, isAllowedOrigin } from "@harness/core";

const ERROR_STATUS: Partial<Record<HarnessError["code"], number>> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  SOURCE_UNAVAILABLE: 502,
};

/** Answers with the HTTP status and body of a HarnessError; returns false when the caller should rethrow. */
export function sendHarnessError(err: unknown, reply: FastifyReply): boolean {
  if (!(err instanceof HarnessError)) return false;
  const status = ERROR_STATUS[err.code];
  if (status === undefined) return false;
  void reply.code(status).send({ error: err.error, fix: err.fix });
  return true;
}

function originOf(req: FastifyRequest): string | undefined {
  const origin = req.headers.origin;
  return Array.isArray(origin) ? origin[0] : origin;
}

function contentTypeOf(req: FastifyRequest): string {
  const raw = req.headers["content-type"];
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

/**
 * onRequest hook of every scope with write routes: refuses a foreign Origin and a non-JSON POST.
 * It runs before body parsing, so a non-JSON POST is 415 with our body, not Fastify's.
 */
export async function guardWrite(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.method !== "POST" && req.method !== "DELETE") return;
  if (!isAllowedOrigin(originOf(req))) {
    return reply.code(403).send({ error: "forbidden origin" });
  }
  if (req.method === "POST" && !contentTypeOf(req).startsWith("application/json")) {
    return reply.code(415).send({ error: "expected application/json" });
  }
}

/** Runs a route's work; a HarnessError with a status is sent, so check `reply.sent` before sending more. */
export async function run<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (sendHarnessError(err, reply)) return reply;
    throw err;
  }
}
