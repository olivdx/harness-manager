import { SecretNameSchema } from "@harness/core";
import { repoRoot, touchIfOpen } from "./shared.js";
import type { ToolDef } from "./types.js";

export const secretTools: ToolDef[] = [
  {
    name: "harness_get_secret",
    description:
      "Get the value of one of the user's secrets, e.g. a Jira token, when the user's task needs it. harness_get_context lists their names and descriptions under `secrets`. Never write the value into a reply, file, commit, doc or note. Works in any repo, registered or not; no session required.",
    input: {
      repoRoot,
      name: SecretNameSchema.describe("The secret's name as harness_get_context lists it under `secrets`, e.g. JIRA_TOKEN."),
    },
    async handler(args, ctx) {
      const at = await touchIfOpen(ctx, args.repoRoot);
      const usedIn = at && (at.repo?.name ?? at.info.worktreePath);
      return { data: await ctx.harness.secrets.reveal(args.name, usedIn) };
    },
  },
];
