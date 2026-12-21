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
