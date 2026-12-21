import { z } from "zod";

export interface PromptDef {
  name: string;
  description: string;
  args: Record<string, z.ZodString | z.ZodOptional<z.ZodString>>;
  render(args: Record<string, string | undefined>): string;
}

const WORKER_STEPS = `1. Call \`harness_get_context\` with \`repoRoot\` set to the absolute path of THIS worktree.
2. Call \`harness_claim_task\` WITHOUT a key: the harness picks the next ready task for you. If nothing is ready, stop and say so.
3. Implement the task. Stay inside its scope. Never work on the main branch.
4. Commit your work so the tree is clean.
5. Call \`harness_verify_feature\` until it passes. Fix failures and commit again; do not edit the verification command.
6. Call \`harness_handoff\` with a short summary. Fix any reported issues, or use \`force\` with a \`reason\` only if fixing is impossible.
7. Do not merge. The user reviews and merges.`;

export const PROMPTS: PromptDef[] = [
  {
    name: "harness-init",
    description: "Register this repo with the harness and plan its first features.",
    args: {},
    render: () => `Set up this repo in the harness.

1. Confirm with the user first that they want this repo registered. Do nothing until they agree.
2. Call \`harness_get_context\` to check the repo is not registered yet.
3. Call \`harness_init\` with a name, the setup command (if any) and the check commands (build, lint, test) that already work in this repo.
4. Call \`harness_get_context\` again: now that the repo is registered it opens the session that the next steps need.
5. Create at least 3 features with \`harness_upsert_feature\`. Each needs a behavior description, a real verification command that can fail, and \`dependsOn\` listing the features it needs merged first.
6. Commit a baseline so the main branch is clean.
7. Call \`harness_check_readiness\` and fix what it reports until the repo is ready.
8. Write no feature code in this session.`,
  },
  {
    name: "harness-start",
    description: "Start a work session in this worktree.",
    args: {},
    render: () => `Start a harness session.

1. Call \`harness_get_context\` with \`repoRoot\` set to this worktree's absolute path.
2. If this worktree already holds a claim, continue it: read \`pauseNote\` for where the last session stopped.
3. Otherwise call \`harness_claim_task\` to take the next ready task.
4. After the user merges anything, call \`harness_get_context\` with \`repoRoot\` set to the main checkout's absolute path (this opens its session), then call \`harness_run_checks\` with that same \`repoRoot\` to confirm main is still green.
5. Do not merge anything yourself.`,
  },
  {
    name: "harness-end",
    description: "Finish this worktree's session.",
    args: {},
    render: () => `End the harness session.

1. Commit all work so the tree is clean.
2. Call \`harness_verify_feature\` for the task you hold and fix failures until it passes.
3. Call \`harness_handoff\` with a short summary and, if you stop mid-task, a \`pauseNote\`.
4. Fix every issue it reports. Use \`force\` together with a \`reason\` only if fixing is impossible.
5. Do not merge. The user reviews and merges.`,
  },
  {
    name: "harness-plan",
    description: "Plan a goal as specs and verifiable features in the harness.",
    args: { goal: z.string().describe("What to plan") },
    render: ({ goal }) => `Act as the planner for this goal: ${goal ?? "(ask the user for the goal)"}

1. Call \`harness_get_context\` with this worktree's absolute path as \`repoRoot\`.
2. Save the spec and the plan with \`harness_save_doc\`. Never write plan or spec files into the repo.
3. Create the features with \`harness_upsert_feature\`: each with a behavior, a real verification command that can fail, and \`dependsOn\` for ordering.
4. Write no feature code in this session. Report the feature list to the user.`,
  },
  {
    name: "harness-dispatch",
    description: "Start parallel workers on the ready features.",
    args: { maxWorkers: z.string().optional().describe("Maximum parallel workers (default 3)") },
    render: ({ maxWorkers }) => {
      const n = maxWorkers && /^[1-9]\d*$/.test(maxWorkers.trim()) ? maxWorkers.trim() : "3";
      return `Dispatch parallel workers (at most ${n}).

1. Call \`harness_get_context\` with this worktree's absolute path as \`repoRoot\`.
2. Call \`harness_list_features\` with \`ready: true\` to see which features can start now.
3. Start up to ${n} workers, one per ready feature, each in its own git worktree on its own new branch that starts at the main branch. Give each worker the text of the \`harness-worker\` prompt (below).
   - Claude Code: launch subagents with worktree isolation.
   - Cursor: ask the user to open that many parallel agents and run the \`harness-worker\` prompt in each.
4. When workers finish, call \`harness_list_features\` again and report the ready-to-merge list to the user.
5. The harness only marks work ready to merge. Never merge: the user reviews and merges.

harness-worker prompt:
${WORKER_STEPS}`;
    },
  },
  {
    name: "harness-worker",
    description: "Worker loop for one task in this worktree.",
    args: {},
    render: () => `You are a harness worker in your own git worktree.\n\n${WORKER_STEPS}`,
  },
];
