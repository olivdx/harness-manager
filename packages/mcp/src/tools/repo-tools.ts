import { HandoffInputObject, HandoffInputSchema, RepoConfigInputSchema, RepoConfigPatchSchema } from "@harness/core";
import { repoRoot } from "./shared.js";
import type { ToolDef } from "./types.js";

export const repoTools: ToolDef[] = [
  {
    name: "harness_init",
    description:
      "Register this git repo with the harness (once per repo, on the user's request). Needs a git checkout that is not registered yet; run harness_get_context first to see whether it is.",
    input: { repoRoot, ...RepoConfigInputSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...config } = args;
      const repo = await ctx.harness.repos.init(ctx.machine, await ctx.resolveRepoRoot(r), config);
      return { data: repo };
    },
  },
  {
    name: "harness_relink",
    description:
      "Re-attach a registered repo to this checkout after its remote changed to another project, or, without a remote, after its folder moved or its git history was rewritten. Only after the user confirms; harness_get_context suggests it when needed.",
    input: { repoRoot },
    async handler(args, ctx) {
      return { data: await ctx.harness.repos.relink(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot)) };
    },
  },
  {
    name: "harness_update_config",
    description:
      "Change the repo's config (description, constraints, check commands, main branch, debug patterns, trace guard, default required skills of new features). Requires a registered repo and an open session: call harness_get_context first.",
    input: { repoRoot, ...RepoConfigPatchSchema.shape },
    async handler(args, ctx) {
      const { repoRoot: r, ...patch } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.repos.updateConfig(repo, patch), sessionId: session.id };
    },
  },
  {
    name: "harness_get_context",
    description:
      "Call first in every session when working in a git repo. Pass your worktree's absolute path as repoRoot. Opens the session and returns the rules, repo config and where the last session stopped.",
    input: { repoRoot },
    async handler(args, ctx) {
      const result = await ctx.harness.context.getContext(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      if (result.managed) {
        ctx.session?.(result.session.id);
        return { data: result, sessionId: result.session.id };
      }
      return { data: result };
    },
  },
  {
    name: "harness_check_readiness",
    description:
      "Run the readiness checks (clean AGENTS-free tree, setup, check commands, at least 3 features) and mark the repo ready when they pass. Requires an open session: call harness_get_context first.",
    input: { repoRoot },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.checks.readiness(repo, info, session), sessionId: session.id };
    },
  },
  {
    name: "harness_handoff",
    description:
      "End your session: runs the clean-tree, claim, check, debug-line and no-trace checks and closes the session when they pass. Requires an open session (harness_get_context) and committed work. force needs a reason and closes the session as unclean.",
    input: { repoRoot, ...HandoffInputObject.shape },
    refine: HandoffInputSchema,
    async handler(args, ctx) {
      const { repoRoot: r, ...input } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.checks.handoff(repo, info, session, input), sessionId: session.id };
    },
  },
];
