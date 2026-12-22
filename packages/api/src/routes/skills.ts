import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HarnessError, isAllowedOrigin, type Harness } from "@harness/core";

const SKILL_ERROR_STATUS: Partial<Record<HarnessError["code"], number>> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  SOURCE_UNAVAILABLE: 502,
};

/** Maps a skill HarnessError to the Marketplace HTTP body; returns false when the caller should rethrow. */
export function sendSkillError(err: unknown, reply: FastifyReply): boolean {
  if (!(err instanceof HarnessError)) return false;
  const status = SKILL_ERROR_STATUS[err.code];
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

async function guardWrite(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.method !== "POST" && req.method !== "DELETE") return;
  if (!isAllowedOrigin(originOf(req))) {
    return reply.code(403).send({ error: "forbidden origin" });
  }
  if (req.method === "POST" && !contentTypeOf(req).startsWith("application/json")) {
    return reply.code(415).send({ error: "expected application/json" });
  }
}

async function run<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (err) {
    if (sendSkillError(err, reply)) return reply;
    throw err;
  }
}

/** Marketplace skill sources and installs: the API's only write routes. */
export async function registerSkillRoutes(app: FastifyInstance, harness: Harness): Promise<void> {
  await app.register(async (scope) => {
    // onRequest runs before body parsing so a non-JSON POST is 415 with our body, not Fastify's.
    scope.addHook("onRequest", guardWrite);

    scope.get("/skills/sources", async (_req, reply) => run(reply, () => harness.skills.listSources()));

    scope.get<{ Params: { id: string }; Querystring: { dir?: string } }>(
      "/skills/sources/:id/entry",
      async (req, reply) => run(reply, () => harness.skills.catalogEntry(req.params.id, req.query.dir ?? "")),
    );

    scope.get("/skills", async (_req, reply) => run(reply, () => harness.skills.listInstalled()));

    scope.get<{ Params: { key: string } }>("/skills/:key", async (req, reply) =>
      run(reply, () => harness.skills.get(req.params.key)),
    );

    scope.post<{ Body: { url?: string; name?: string } }>("/skills/sources", async (req, reply) => {
      const created = await run(reply, () =>
        harness.skills.addSource({ url: req.body?.url ?? "", name: req.body?.name }),
      );
      if (reply.sent) return created;
      return reply.code(201).send(created);
    });

    scope.post<{ Params: { id: string } }>("/skills/sources/:id/refresh", async (req, reply) =>
      run(reply, () => harness.skills.refreshSource(req.params.id)),
    );

    scope.delete<{ Params: { id: string } }>("/skills/sources/:id", async (req, reply) => {
      const done = await run(reply, () => harness.skills.removeSource(req.params.id));
      if (reply.sent) return done;
      return reply.code(204).send();
    });

    scope.post<{ Body: { sourceId?: string; dir?: string; catalogCommit?: string } }>(
      "/skills/install",
      async (req, reply) => {
        const installed = await run(reply, () =>
          harness.skills.install({
            sourceId: req.body?.sourceId ?? "",
            dir: req.body?.dir ?? "",
            catalogCommit: req.body?.catalogCommit ?? "",
          }),
        );
        if (reply.sent) return installed;
        return reply.code(201).send(installed);
      },
    );

    scope.post<{ Body: { sourceId?: string; catalogCommit?: string } }>("/skills/install-all", async (req, reply) => {
      const installed = await run(reply, () =>
        harness.skills.installAll({
          sourceId: req.body?.sourceId ?? "",
          catalogCommit: req.body?.catalogCommit ?? "",
        }),
      );
      if (reply.sent) return installed;
      return reply.code(201).send(installed);
    });

    scope.post<{ Params: { key: string }; Body: { catalogCommit?: string } }>(
      "/skills/:key/update",
      async (req, reply) =>
        run(reply, () => harness.skills.update({ key: req.params.key, catalogCommit: req.body?.catalogCommit ?? "" })),
    );

    scope.delete<{ Params: { key: string } }>("/skills/:key", async (req, reply) => {
      const done = await run(reply, () => harness.skills.uninstall(req.params.key));
      if (reply.sent) return done;
      return reply.code(204).send();
    });
  });
}
