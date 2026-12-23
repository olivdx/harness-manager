import type { FastifyInstance } from "fastify";
import { HarnessError, withDbErrors, type Harness } from "@harness/core";
import { guardWrite, run } from "./write-guard.js";

/** Name, code and stack frames only: the message of an unexpected error may quote the submitted value. */
function withoutMessage(err: unknown): Error {
  const { name = "Error", code, stack } = (err ?? {}) as { name?: string; code?: unknown; stack?: string };
  const title = typeof code === "string" ? `${name} ${code}` : name;
  // Only the lines at the end: a message can have several lines.
  const frames = /(?:\n\s+at [^\n]*)+$/.exec(stack ?? "")?.[0] ?? "";
  const safe = new Error(title);
  safe.stack = `${title} (message withheld)${frames}`;
  return safe;
}

/** Secrets for agents: list, add, edit, delete. No route returns a value; agents read them through MCP. */
export async function registerSecretRoutes(app: FastifyInstance, harness: Harness): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", guardWrite);

    // Runs before the app's error handler, which logs unexpected errors.
    scope.setErrorHandler(async (err) => {
      const status = (err as { statusCode?: number }).statusCode;
      if (typeof status === "number" && status >= 400 && status < 500) throw err;
      const mapped = await withDbErrors(() => Promise.reject(err)).catch((x: unknown) => x);
      throw mapped instanceof HarnessError ? mapped : withoutMessage(err);
    });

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
