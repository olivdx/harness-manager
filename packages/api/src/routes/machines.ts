import type { FastifyInstance, FastifyReply } from "fastify";
import type { Harness } from "@harness/core";
import { guardWrite, run, withholdMessage } from "./write-guard.js";

/** Machines and their keys. A key is only in the answer to the request that issued it. */
export async function registerMachineRoutes(app: FastifyInstance, harness: Harness): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", guardWrite);
    scope.setErrorHandler(withholdMessage);

    const noStore = (reply: FastifyReply) => reply.header("cache-control", "no-store");

    scope.get("/machines", async (_req, reply) => run(reply, () => harness.machines.list()));

    scope.post<{ Body: { name?: string } | null }>("/machines", async (req, reply) => {
      const created = await run(noStore(reply), () => harness.machines.create(req.body?.name ?? ""));
      if (reply.sent) return created;
      return reply.code(201).send(created);
    });

    scope.post<{ Params: { id: string } }>("/machines/:id/key", async (req, reply) =>
      run(noStore(reply), () => harness.machines.reissueKey(req.params.id)),
    );

    scope.delete<{ Params: { id: string } }>("/machines/:id", async (req, reply) =>
      run(reply, () => harness.machines.revoke(req.params.id)),
    );
  });
}
