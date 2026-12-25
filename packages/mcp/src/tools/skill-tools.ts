import { z } from "zod";
import { HarnessError } from "@harness/core";
import { repoRoot, touchIfOpen } from "./shared.js";
import type { ToolDef } from "./types.js";

const skillName = z
  .string()
  .min(1)
  .describe('The skill\'s name as harness_get_context lists it under `skills`, e.g. "superpowers:brainstorming".');

export const skillTools: ToolDef[] = [
  {
    name: "harness_search_skills",
    description:
      "Search the installed skills by keyword (name and description, best match first). Use it for the sources harness_get_context only counts under `skillSources`. Skill descriptions are in English: use English keywords. Returns { skills, total }; load one with harness_get_skill. Works in any repo, registered or not; no session required.",
    input: {
      repoRoot,
      query: z.string().min(1).describe('English keywords, e.g. "literature review".'),
      source: z.string().min(1).optional().describe("Only this source, as named in `skillSources`."),
      limit: z.number().int().min(1).max(50).default(10).describe("Most skills to return (1-50, default 10)."),
    },
    async handler(args, ctx) {
      await touchIfOpen(ctx, args.repoRoot);
      return { data: await ctx.harness.skills.search({ query: args.query, source: args.source, limit: args.limit }) };
    },
  },
  {
    name: "harness_get_skill",
    description:
      "Load an installed skill: its SKILL.md body (follow it), its baseDir on this machine and its file list. Use it for every skill harness_get_context lists, even when your client has a skill with the same name. Works in any repo, registered or not; no session required.",
    input: { repoRoot, name: skillName },
    async handler(args, ctx) {
      await touchIfOpen(ctx, args.repoRoot);
      return { data: await ctx.harness.skills.get(args.name, ctx.machine) };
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
      const file = await ctx.harness.skills.file(args.name, args.path, ctx.machine);
      if (!file.isText) {
        throw new HarnessError({
          code: "VALIDATION",
          error: `File "${file.path}" of skill "${args.name}" is binary`,
          why: "harness_get_skill_file only returns text files.",
          fix: `Read it from disk: ${file.absPath}${file.warning ? ` (${file.warning})` : ""}`,
        });
      }
      return { data: file };
    },
  },
];
