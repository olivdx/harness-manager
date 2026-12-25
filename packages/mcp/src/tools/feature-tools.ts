import { z } from "zod";
import {
  FeatureInputObject,
  FeatureInputSchema,
  FeatureKeySchema,
  HarnessError,
  RunService,
  type CheckCommand,
  type RunView,
} from "@harness/core";
import { repoRoot, touchSession } from "./shared.js";
import type { ToolDef } from "./types.js";

const key = FeatureKeySchema.describe("Feature key, e.g. F01.");
const reason = z.string().min(1).describe("Why; recorded in the feature history.");
const waitSec = z
  .number()
  .int()
  .min(1)
  .max(600)
  .default(120)
  .describe("Seconds to wait for the run before returning it still running (1-600, default 120).");

const STILL_RUNNING = "Still running. Call harness_get_run with this runId later.";
const DIRTY = "Verification passed on a dirty working tree. Commit your changes, then call harness_verify_feature again.";
const FAILED = "See run.tail for the failure; fix it and verify again.";

const LOAD_SKILLS =
  "Before you start, load each skill in requiredSkills with harness_get_skill, passing repoRoot. harness_verify_feature refuses until they are loaded in this session.";

const isPending = (r: RunView) => r.status === "running" || r.status === "queued";
const isFailed = (r: RunView) => r.status === "failed" || r.status === "timed_out";

export const featureTools: ToolDef[] = [
  {
    name: "harness_list_features",
    description:
      "List the repo's features with state and readiness (ready = all dependencies merged). hasDescription says whether a feature has a description; the text comes with harness_claim_task. Needs a registered repo; no session required. Optional filters: state, ready.",
    input: {
      repoRoot,
      state: z.enum(["not_started", "active", "blocked", "passing", "merged"]).optional(),
      ready: z.boolean().optional(),
    },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      await touchSession(ctx, repo, info);
      const features = await ctx.harness.features.list(repo.id, { state: args.state, ready: args.ready });
      // Descriptions are whole plan sections: listing them all would flood the agent's context.
      return { data: features.map(({ description, ...f }) => ({ ...f, hasDescription: description !== null })) };
    },
  },
  {
    name: "harness_upsert_feature",
    description:
      "Create or edit a feature (behavior, a Markdown description with the task's plan section, and a verification command that can fail). Requires an open session (harness_get_context). Only not_started or blocked features can be edited; state blocked needs blockedReason.",
    input: { repoRoot, ...FeatureInputObject.shape },
    refine: FeatureInputSchema,
    async handler(args, ctx) {
      const { repoRoot: r, ...input } = args;
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(r));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.features.upsert(repo, session, input), sessionId: session.id };
    },
  },
  {
    name: "harness_claim_task",
    description:
      "Claim a feature for this worktree (not_started -> active); without key, claims the next ready one. Requires an open session, a ready repo and a feature branch (not the main branch).",
    input: { repoRoot, key: FeatureKeySchema.optional().describe("Feature key; omit to take the next ready feature.") },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      const feature = await ctx.harness.features.claim(repo, info, session, args.key);
      const hasSkills = Array.isArray(feature.requiredSkills) && feature.requiredSkills.length > 0;
      return { data: { ...feature, ...(hasSkills ? { hint: LOAD_SKILLS } : {}) }, sessionId: session.id };
    },
  },
  {
    name: "harness_release_task",
    description:
      "Give up a task you hold (active -> not_started or blocked) with a reason. Requires an open session and that this worktree holds the claim.",
    input: { repoRoot, key, to: z.enum(["not_started", "blocked"]), reason },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return {
        data: await ctx.harness.features.release(repo, info, session, args.key, args.to, args.reason),
        sessionId: session.id,
      };
    },
  },
  {
    name: "harness_reopen_feature",
    description:
      "Reopen a passing or merged feature that turned out broken, with a reason. Requires an open session.",
    input: { repoRoot, key, reason },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.features.reopen(repo, session, args.key, args.reason), sessionId: session.id };
    },
  },
  {
    name: "harness_mark_merged",
    description:
      "Record that the user merged a passing feature (passing -> merged). Only after the user confirms the merge. Requires an open session.",
    input: { repoRoot, key },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      return { data: await ctx.harness.features.markMerged(repo, session, args.key), sessionId: session.id };
    },
  },
  {
    name: "harness_verify_feature",
    description:
      "Run the feature's verification on the server and, when it passes on a clean committed tree, mark it passing. Requires an open session, the feature active and held by this worktree, on its claim branch, with its requiredSkills loaded in this session; commit first. Waits up to waitSec; if still running, poll harness_get_run with run.id.",
    input: { repoRoot, key, waitSec },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      const { run, feature, warnings } = await ctx.harness.features.verify(repo, info, session, args.key, args.waitSec);
      let hint: string | undefined;
      if (isPending(run)) hint = STILL_RUNNING;
      else if (run.status === "passed" && run.dirty) hint = DIRTY;
      else if (isFailed(run)) hint = FAILED;
      return { data: { run, feature, ...(hint ? { hint } : {}), ...(warnings.length > 0 ? { warnings } : {}) }, sessionId: session.id };
    },
  },
  {
    name: "harness_run_checks",
    description:
      "Run every configured check command (tests, lint, build) in this worktree on the server, one at a time, and wait up to waitSec in total. Requires an open session and at least one check command (set with harness_update_config). Unfinished runs can be polled with harness_get_run.",
    input: { repoRoot, waitSec },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      const session = await ctx.harness.sessions.requireOpen(repo, info);
      ctx.session?.(session.id);
      const checks = Array.isArray(repo.checkCommands) ? (repo.checkCommands as unknown as CheckCommand[]) : [];
      if (checks.length === 0) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: "This repo has no check commands configured.",
          why: "harness_run_checks runs the repo's configured check commands and there are none.",
          fix: "Ask the user for the commands, then call harness_update_config with checkCommands.",
        });
      }
      const ids: string[] = [];
      for (const check of checks) {
        ids.push(
          await ctx.harness.runs.start({
            repo,
            sessionId: session.id,
            machine: info.machine,
            worktreePath: info.worktreePath,
            kind: "check",
            command: check.command,
            timeoutSec: RunService.timeoutFor(check),
            exclusive: check.exclusive ?? false,
          }),
        );
      }
      const deadline = Date.now() + args.waitSec * 1000;
      const runs: RunView[] = [];
      for (const id of ids) {
        const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        runs.push(await ctx.harness.runs.wait(id, remaining));
      }
      let hint: string | undefined;
      if (runs.some(isPending)) hint = STILL_RUNNING;
      else if (runs.some(isFailed)) hint = FAILED;
      return { data: { runs, ...(hint ? { hint } : {}) }, sessionId: session.id };
    },
  },
  {
    name: "harness_get_run",
    description:
      "Fetch a verification or check run by runId (from harness_verify_feature or harness_run_checks). Needs a registered repo; no session required. Returns { run, feature } where feature is { key, state } of the feature the run verified, or null for check runs.",
    input: { repoRoot, runId: z.string().min(1) },
    async handler(args, ctx) {
      const { info, repo } = await ctx.harness.repos.require(ctx.machine, await ctx.resolveRepoRoot(args.repoRoot));
      await touchSession(ctx, repo, info);
      const run = await ctx.harness.runs.get(args.runId);
      const row = await ctx.harness.prisma.verificationRun.findUnique({
        where: { id: args.runId },
        select: { feature: { select: { key: true, state: true } } },
      });
      return { data: { run, feature: row?.feature ?? null } };
    },
  },
];
