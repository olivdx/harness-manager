import { z } from "zod";
import { HarnessError } from "@harness/core";
import { repoRoot, touchSession } from "./shared.js";
import type { ToolContext, ToolDef } from "./types.js";

const skillName = z
  .string()
  .min(1)
  .describe('The skill\'s name as harness_get_context lists it under `skills`, e.g. "superpowers:brainstorming".');

/**
 * Skills are installed for the whole machine, so these tools need no registered repo and no session.
 * When the worktree has an open session the call still keeps it alive and shows up in its timeline.
 */
async function touchIfOpen(ctx: ToolContext, root: string | undefined): Promise<void> {
  try {
    const { info, repo } = await ctx.harness.repos.resolve(await ctx.resolveRepoRoot(root));
    if (repo) await touchSession(ctx, repo, info);
  } catch {
    // No resolvable worktree: the skill is still served.
  }
}

export const skillTools: ToolDef[] = [
  {
    name: "harness_get_skill",
    description:
      "Load an installed skill: its SKILL.md body (follow it), its baseDir on this machine and its file list. Use it for every skill harness_get_context lists, even when your client has a skill with the same name. Works in any repo, registered or not; no session required.",
    input: { repoRoot, name: skillName },
    async handler(args, ctx) {
      await touchIfOpen(ctx, args.repoRoot);
      return { data: await ctx.harness.skills.get(args.name) };
    },
  },
  {
    name: "harness_get_skill_file",
    description:
      "Read one text file of an installed skill (a path from harness_get_skill's files). Binary files are not returned: read them from the skill's baseDir. Works in any repo, registered or not; no session required.",
    input: {
      repoRoot,
      name: skillName,
      path: z.string().min(1).describe("The file's path inside the skill, as harness_get_skill lists it, e.g. scripts/run.sh."),
    },
    async handler(args, ctx) {
      await touchIfOpen(ctx, args.repoRoot);
      const file = await ctx.harness.skills.file(args.name, args.path);
      if (!file.isText) {
        throw new HarnessError({
          code: "VALIDATION",
          error: `File "${file.path}" of skill "${args.name}" is binary`,
          why: "harness_get_skill_file only returns text files.",
          fix: `Read it from disk: ${file.absPath}`,
        });
      }
      return { data: file };
    },
  },
];
