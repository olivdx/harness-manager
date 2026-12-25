import type { FastifyInstance } from "fastify";
import type { Harness } from "@harness/core";
import { guardWrite, run, withholdMessage } from "./write-guard.js";

/** Secrets for agents: list, add, edit, delete. No route returns a value; agents read them through MCP. */
export async function registerSecretRoutes(app: FastifyInstance, harness: Harness): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", guardWrite);

    scope.setErrorHandler(withholdMessage);

    scope.get("/secrets", async (_req, reply) => run(reply, () => harness.secrets.list()));

    scope.post<{ Body: { name?: string; description?: string; value?: string } | null }>(
      "/secrets",
      async (req, reply) => {
        const created = await run(reply, () =>
          harness.secrets.create({
            name: req.body?.name ?? "",
            description: req.body?.description,
            value: req.body?.value ?? "",
          }),
        );
        if (reply.sent) return created;
        return reply.code(201).send(created);
      },
    );

    scope.post<{ Params: { name: string }; Body: { description?: string; value?: string } | null }>(
      "/secrets/:name",
      async (req, reply) =>
        run(reply, () =>
          harness.secrets.update(req.params.name, { description: req.body?.description, value: req.body?.value }),
        ),
    );

    scope.delete<{ Params: { name: string } }>("/secrets/:name", async (req, reply) => {
      const done = await run(reply, () => harness.secrets.remove(req.params.name));
      if (reply.sent) return done;
      return reply.code(204).send();
    });
  });
}
