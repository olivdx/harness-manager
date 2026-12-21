import { HarnessError } from "../errors.js";
import type { Agent, Decision, DocKind, Document, Prisma, Repo, RepoNotes } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { AgentInput, DecisionInput, DocInput, NotesPatch } from "../schemas/index.js";
import { isUniqueViolation } from "./db-errors.js";

export interface DocSummary {
  slug: string;
  kind: DocKind;
  title: string;
  trigger: string | null;
  updatedAt: Date;
}

export class KnowledgeService {
  constructor(private readonly deps: HarnessDeps) {}

  async addDecision(repo: Repo, input: DecisionInput): Promise<Decision> {
    try {
      return await this.deps.prisma.decision.create({
        data: {
          repoId: repo.id,
          key: input.key,
          date: input.date,
          title: input.title,
          rationale: input.rationale,
          rejected: input.rejected ?? null,
          constraints: input.constraints ?? null,
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: `Decision "${input.key}" already exists`,
          why: "Decisions are append-only; an existing decision cannot be overwritten.",
          fix: "Choose a new unique key for this decision (for example a later date or a more specific slug).",
        });
      }
      throw e;
    }
  }

  listDecisions(repoId: string, limit = 50): Promise<Decision[]> {
    return this.deps.prisma.decision.findMany({
      where: { repoId },
      orderBy: [{ createdAt: "desc" }, { key: "desc" }],
      take: limit,
    });
  }

  async upsertAgent(repo: Repo, input: AgentInput): Promise<Agent> {
    const where = { repoId_key: { repoId: repo.id, key: input.key } };
    const update: Prisma.AgentUpdateInput = { role: input.role, instructions: input.instructions };
    if (input.model !== undefined) update.model = input.model;
    if (input.tools !== undefined) update.tools = input.tools as Prisma.InputJsonValue;
    return this.deps.prisma.agent.upsert({
      where,
      update,
      create: {
        repoId: repo.id,
        key: input.key,
        role: input.role,
        model: input.model ?? null,
        tools: (input.tools ?? []) as Prisma.InputJsonValue,
        instructions: input.instructions,
      },
    });
  }

  listAgents(repoId: string): Promise<Agent[]> {
    return this.deps.prisma.agent.findMany({ where: { repoId }, orderBy: { key: "asc" } });
  }

  async saveDoc(repo: Repo, input: DocInput): Promise<Document> {
    const update: Prisma.DocumentUpdateInput = { kind: input.kind, title: input.title, body: input.body };
    if (input.trigger !== undefined) update.trigger = input.trigger;
    if (input.featureKeys !== undefined) update.featureKeys = input.featureKeys as Prisma.InputJsonValue;
    return this.deps.prisma.document.upsert({
      where: { repoId_slug: { repoId: repo.id, slug: input.slug } },
      update,
      create: {
        repoId: repo.id,
        kind: input.kind,
        slug: input.slug,
        title: input.title,
        body: input.body,
        trigger: input.trigger ?? null,
        featureKeys: (input.featureKeys ?? []) as Prisma.InputJsonValue,
      },
    });
  }

  async getDoc(repoId: string, slug: string): Promise<Document> {
    const doc = await this.deps.prisma.document.findUnique({ where: { repoId_slug: { repoId, slug } } });
    if (!doc) {
      throw new HarnessError({
        code: "NOT_FOUND",
        error: `Document "${slug}" not found`,
        why: "No document with this slug exists in this repo.",
        fix: "Call harness_list_docs to see the available slugs, or create it with harness_save_doc.",
      });
    }
    return doc;
  }

  listDocs(repoId: string, kind?: DocKind): Promise<DocSummary[]> {
    return this.deps.prisma.document.findMany({
      where: kind ? { repoId, kind } : { repoId },
      select: { slug: true, kind: true, title: true, trigger: true, updatedAt: true },
      orderBy: [{ kind: "asc" }, { slug: "asc" }],
    });
  }

  async getNotes(repoId: string): Promise<RepoNotes> {
    const { prisma } = this.deps;
    const found = await prisma.repoNotes.findUnique({ where: { repoId } });
    if (found) return found;
    return prisma.repoNotes.upsert({ where: { repoId }, update: {}, create: { repoId } });
  }

  updateNotes(repo: Repo, patch: NotesPatch): Promise<RepoNotes> {
    return this.deps.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO "RepoNotes" ("repoId", "knownIssues", "nextSteps", "updatedAt")
          VALUES (${repo.id}, '[]'::jsonb, '[]'::jsonb, now()) ON CONFLICT ("repoId") DO NOTHING`;
        await tx.$queryRaw`SELECT "repoId" FROM "RepoNotes" WHERE "repoId" = ${repo.id} FOR UPDATE`;
        const cur = await tx.repoNotes.findUniqueOrThrow({ where: { repoId: repo.id } });
        return tx.repoNotes.update({
          where: { repoId: repo.id },
          data: {
            knownIssues: applyList(cur.knownIssues, patch.addKnownIssues, patch.removeKnownIssues),
            nextSteps: applyList(cur.nextSteps, patch.addNextSteps, patch.removeNextSteps),
          },
        });
      },
      { timeout: 15_000, maxWait: 15_000 },
    );
  }
}

function applyList(current: unknown, add?: string[], remove?: string[]): Prisma.InputJsonValue {
  let list = Array.isArray(current) ? (current as string[]) : [];
  if (remove?.length) {
    const drop = new Set(remove);
    list = list.filter((x) => !drop.has(x));
  }
  const out = [...list];
  for (const item of add ?? []) if (!out.includes(item)) out.push(item);
  return out;
}
