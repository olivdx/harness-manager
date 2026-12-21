import type { FastifyInstance, FastifyReply } from "fastify";
import type { Harness } from "@harness/core";

type IdParams = { Params: { id: string } };

export function registerRepoRoutes(app: FastifyInstance, harness: Harness): void {
  const { read, prisma } = harness;

  /** True when the repo exists; otherwise sends the 404 and returns false. */
  async function repoExists(id: string, reply: FastifyReply): Promise<boolean> {
    const r = await prisma.repo.findUnique({ where: { id }, select: { id: true } });
    if (!r) void reply.code(404).send({ error: "repo not found" });
    return r !== null;
  }

  /** A GET /repos/:id/<suffix> route that 404s for an unknown repo, else sends `load(id)`. */
  function scoped(suffix: string, load: (id: string) => Promise<unknown>): void {
    app.get<IdParams>(`/repos/:id${suffix}`, async (req, reply) => {
      if (!(await repoExists(req.params.id, reply))) return reply;
      return load(req.params.id);
    });
  }

  app.get("/repos", async () => read.listRepos());

  app.get<IdParams>("/repos/:id", async (req, reply) => {
    const r = await read.repo(req.params.id);
    return r ?? reply.code(404).send({ error: "repo not found" });
  });

  scoped("/live", (id) => read.live(id));
  scoped("/features", (id) => read.features(id));
  scoped("/notes", (id) => read.notes(id));
  scoped("/decisions", (id) => read.decisions(id));
  scoped("/agents", (id) => read.agents(id));
  scoped("/docs", (id) => read.docs(id));
  scoped("/sessions", (id) => read.sessions(id));

  app.get<IdParams & { Querystring: { days?: unknown } }>("/repos/:id/stats/runs", async (req, reply) => {
    const raw = req.query.days;
    const days = raw === undefined ? 14 : raw === "14" ? 14 : raw === "30" ? 30 : null;
    if (days === null) return reply.code(400).send({ error: "days must be 14 or 30" });
    if (!(await repoExists(req.params.id, reply))) return reply;
    return read.runStats(req.params.id, days);
  });

  app.get<{ Params: { id: string; slug: string } }>("/repos/:id/docs/:slug", async (req, reply) => {
    if (!(await repoExists(req.params.id, reply))) return reply;
    const d = await read.doc(req.params.id, req.params.slug);
    return d ?? reply.code(404).send({ error: "doc not found" });
  });
}
