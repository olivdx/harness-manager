import { z } from "zod";
import type { Repo } from "@harness/core";
import type { WorktreeInfo } from "@harness/core";
import type { ToolContext } from "./types.js";

export const repoRoot = z
  .string()
  .optional()
  .describe(
    "Absolute path of the git worktree you are working in. Always pass it when you work in a git worktree or as one of several parallel agents; omit only if your client's single workspace root is your worktree.",
  );

/**
 * Read tools do not require a session, but when this worktree has an open one they keep it alive
 * (lastSeenAt, pid) and show up in its timeline. No open session: nothing happens, no error.
 */
export async function touchSession(ctx: ToolContext, repo: Repo, info: WorktreeInfo): Promise<void> {
  const session = await ctx.harness.sessions.touchOpen(repo, info);
  if (session) ctx.session?.(session.id);
}

/**
 * For tools that serve the whole machine (skills, secrets): they need no registered repo and no session.
 * When the worktree has an open session the call still keeps it alive and shows up in its timeline.
 * Returns where the call came from, or null without a resolvable worktree.
 */
export async function touchIfOpen(
  ctx: ToolContext,
  root: string | undefined,
): Promise<{ info: WorktreeInfo; repo: Repo | null } | null> {
  try {
    const { info, repo } = await ctx.harness.repos.resolve(await ctx.resolveRepoRoot(root));
    if (repo) await touchSession(ctx, repo, info);
    return { info, repo };
  } catch {
    return null;
  }
}
