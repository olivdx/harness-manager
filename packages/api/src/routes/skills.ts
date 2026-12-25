import type { FastifyInstance } from "fastify";
import type { Harness } from "@harness/core";
import { guardWrite, run } from "./write-guard.js";

/** Marketplace skill sources and installs. */
export async function registerSkillRoutes(app: FastifyInstance, harness: Harness): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", guardWrite);

    scope.get("/skills/sources", async (_req, reply) => run(reply, () => harness.skills.listSources()));

    scope.get<{ Params: { id: string }; Querystring: { dir?: string } }>(
      "/skills/sources/:id/entry",
      async (req, reply) => run(reply, () => harness.skills.catalogEntry(req.params.id, req.query.dir ?? "")),
    );

    scope.get("/skills", async (_req, reply) => run(reply, () => harness.skills.listInstalled()));

    scope.get<{ Params: { key: string } }>("/skills/:key", async (req, reply) =>
      run(reply, () => harness.skills.get(req.params.key, harness.localMachine)),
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
