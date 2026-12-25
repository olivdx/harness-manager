import { z } from "zod";
import { AgentInputSchema, DecisionInputSchema, DocInputSchema, NotesPatchSchema } from "@harness/core";
import { repoRoot, touchSession } from "./shared.js";
import type { ToolDef } from "./types.js";

export const knowledgeTools: ToolDef[] = [
  {
    name: "harness_update_notes",
    description:
      "Add or remove known issues and next steps in the repo's shared notes (add* appends, remove* deletes exact matches). Requires an open session (harness_get_context). Returns the updated notes.",
    input: { repoRoot, ...NotesPatchSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...patch } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.knowledge.updateNotes(repo, patch), sessionId: session.id };
    },
  },
  {
    name: "harness_add_decision",
    description:
      "Record a design decision (append-only: a key that already exists is an error, pick a new key). Requires an open session (harness_get_context).",
    input: { repoRoot, ...DecisionInputSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...input } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.knowledge.addDecision(repo, input), sessionId: session.id };
    },
  },
  {
    name: "harness_list_decisions",
    description:
      "List the repo's recorded decisions, newest first. Needs a registered repo; no session required. Optional limit (1-200, default 50).",
    input: { repoRoot, limit: z.number().int().min(1).max(200).optional() },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      await touchSession(ctx, repo, info);
      return { data: await ctx.harness.knowledge.listDecisions(repo.id, args.limit) };
    },
  },
  {
    name: "harness_upsert_agent",
    description:
      "Create or edit an agent definition (role, model, tools, instructions) stored in the harness. Requires an open session (harness_get_context). On edit, omitted optional fields (model, tools) keep their stored values; they cannot be cleared.",
    input: { repoRoot, ...AgentInputSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...input } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.knowledge.upsertAgent(repo, input), sessionId: session.id };
    },
  },
  {
    name: "harness_save_doc",
    description:
      "Create or overwrite a spec, plan, topic or note document in the harness. This is the place for specs, plans and notes INSTEAD of writing files into the repo: the repo must stay free of agent files. Requires an open session (harness_get_context). Same slug overwrites; omitted optional fields (trigger, featureKeys) keep their stored values and cannot be cleared.",
    input: { repoRoot, ...DocInputSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...input } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.knowledge.saveDoc(repo, input), sessionId: session.id };
    },
  },
  {
    name: "harness_get_doc",
    description:
      "Read one document (spec, plan, topic or note) with its full body by slug. Needs a registered repo; no session required. Use harness_list_docs to find slugs.",
    input: { repoRoot, slug: DocInputSchema.shape.slug },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      await touchSession(ctx, repo, info);
      return { data: await ctx.harness.knowledge.getDoc(repo.id, args.slug) };
    },
  },
  {
    name: "harness_list_docs",
    description:
      "List the repo's documents (slug, kind, title, trigger, updatedAt; no bodies). Needs a registered repo; no session required. Optional kind filter: spec, plan, topic, note.",
    input: { repoRoot, kind: z.enum(["spec", "plan", "topic", "note"]).optional() },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      await touchSession(ctx, repo, info);
      return { data: await ctx.harness.knowledge.listDocs(repo.id, args.kind) };
    },
  },
];
