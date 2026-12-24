# Harness prompts

> Generated from `packages/mcp/src/prompts.ts` by `pnpm docs:prompts`. Do not edit by hand.

The harness MCP server publishes these prompts. Use them from a client that supports MCP prompts:

- **Claude Code:** type `/mcp__harness__harness-start` (any prompt name works the same way). Prompts with arguments take them after the name, for example `/mcp__harness__harness-plan add billing`.
- **Cursor:** MCP prompts are not always exposed. If your build does not list them, copy the text below into the chat.

The text below is each prompt rendered with its default arguments, for clients without prompt support.

## harness-init

Register this repo with the harness and plan its first features.

```text
Set up this repo in the harness. Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Confirm with the user first that they want this repo registered. Do nothing until they agree.
2. Call `harness_get_context` to check the repo is not registered yet.
3. Call `harness_init` with a name, the setup command (if any) and the check commands (build, lint, test) that already work in this repo.
4. Call `harness_get_context` again: now that the repo is registered it opens the session that the next steps need.
5. Create at least 3 features with `harness_upsert_feature`. Each needs a behavior description, a real verification command that can fail, and `dependsOn` listing the features it needs merged first.
6. Commit a baseline so the main branch is clean.
7. Call `harness_check_readiness` and fix what it reports until the repo is ready.
8. Write no feature code in this session.
9. Call `harness_handoff` with a short summary to close the session.
```

## harness-start

Start a work session in this worktree.

```text
Start a harness session. Pass `repoRoot` = this worktree's absolute path on EVERY harness call. The one exception is step 4, which passes the main checkout's path instead.

1. Call `harness_get_context` with `repoRoot` set to this worktree's absolute path.
2. If this worktree already holds a claim, continue it: load every skill in `claim.requiredSkills` with `harness_get_skill`, and read `pauseNote` for where the last session stopped.
3. Otherwise call `harness_claim_task` to take the next ready task.
4. After the user merges anything, call `harness_get_context` with `repoRoot` set to the main checkout's absolute path (this opens its session), then call `harness_run_checks` with that same `repoRoot` to confirm main is still green.
5. Do not merge anything yourself.
```

## harness-end

Finish this worktree's session.

```text
End the harness session. Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Commit all work so the tree is clean.
2. If the task you hold is finished, call `harness_verify_feature` and fix failures until it passes.
3. If it is not finished or cannot pass (broken verification, missing secret, external blocker): commit your work in progress, then either call `harness_release_task` with `key`, `to: "blocked"` and a `reason`, or keep the claim and pass a `pauseNote` to the handoff.
4. Call `harness_handoff` with a short summary and, if you stop mid-task, a `pauseNote`.
5. Fix every issue it reports. Use `force` together with a `reason` only if fixing is impossible.
6. Do not merge. The user reviews and merges.
```

## harness-plan

Plan a goal as specs and verifiable features in the harness.

Arguments: `goal` (optional).

```text
Act as the planner for this goal: (ask the user for the goal)

Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Call `harness_get_context` with this worktree's absolute path as `repoRoot`.
2. Save the spec and the plan with `harness_save_doc`. Never write plan or spec files into the repo.
3. Create the features with `harness_upsert_feature`: each with a behavior, a `description` holding the task's full section of the plan (files, interfaces, steps; copied as Markdown, not summarized), the `requiredSkills` its work needs, a real verification command that can fail, and `dependsOn` for ordering.
4. Write no feature code in this session. Report the feature list to the user.
5. Call `harness_handoff` with a short summary to close the session.
```

## harness-dispatch

Start parallel workers on the ready features.

Arguments: `maxWorkers` (optional).

```text
Dispatch parallel workers (at most 3). Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Call `harness_get_context` with this worktree's absolute path as `repoRoot`.
2. Call `harness_list_features` with `ready: true` to see which features can start now.
3. Start up to 3 workers, one per ready feature, each in its own git worktree on its own new branch that starts at the main branch. Give each worker the text of the `harness-worker` prompt (below).
   - Claude Code: launch subagents with worktree isolation.
   - Cursor: ask the user to open that many parallel agents and run the `harness-worker` prompt in each.
   Tell each worker to pass its OWN worktree path as `repoRoot` on every call; a worker that omits it acts on this checkout's session. A worker that cannot finish releases its task with `harness_release_task` (`to: "blocked"` and a reason) or hands off with a `pauseNote`.
4. When workers finish, call `harness_list_features` again and report the ready-to-merge list to the user.
5. Call `harness_handoff` with a short summary to close this orchestrator session (it holds no claim).
6. The harness only marks work ready to merge. Never merge: the user reviews and merges.

harness-worker prompt:
Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Call `harness_get_context` with `repoRoot` set to the absolute path of THIS worktree.
2. Call `harness_claim_task` with the same `repoRoot` and no `key`: the harness picks the next ready task for you. If nothing is ready, call `harness_handoff` with a short summary, then stop and say so.
3. Load every skill in the task's `requiredSkills` with `harness_get_skill` and follow them.
4. Read the task's `description` (its section of the plan), then implement the task. Stay inside its scope. Never work on the main branch.
5. Commit your work so the tree is clean.
6. Call `harness_verify_feature` until it passes. Fix failures and commit again; do not edit the verification command.
7. If it cannot pass (broken verification, missing secret, external blocker), commit your work in progress, call `harness_release_task` with `key`, `to: "blocked"` and a `reason` — or, if you will continue later, skip the release and hand off with a `pauseNote` — then call `harness_handoff`.
8. Once verification passes, call `harness_handoff` with a short summary. Fix any reported issues, or use `force` with a `reason` only if fixing is impossible.
9. Do not merge. The user reviews and merges.
```

## harness-worker

Worker loop for one task in this worktree.

```text
You are a harness worker in your own git worktree.

Pass `repoRoot` = this worktree's absolute path on EVERY harness call.

1. Call `harness_get_context` with `repoRoot` set to the absolute path of THIS worktree.
2. Call `harness_claim_task` with the same `repoRoot` and no `key`: the harness picks the next ready task for you. If nothing is ready, call `harness_handoff` with a short summary, then stop and say so.
3. Load every skill in the task's `requiredSkills` with `harness_get_skill` and follow them.
4. Read the task's `description` (its section of the plan), then implement the task. Stay inside its scope. Never work on the main branch.
5. Commit your work so the tree is clean.
6. Call `harness_verify_feature` until it passes. Fix failures and commit again; do not edit the verification command.
7. If it cannot pass (broken verification, missing secret, external blocker), commit your work in progress, call `harness_release_task` with `key`, `to: "blocked"` and a `reason` — or, if you will continue later, skip the release and hand off with a `pauseNote` — then call `harness_handoff`.
8. Once verification passes, call `harness_handoff` with a short summary. Fix any reported issues, or use `force` with a `reason` only if fixing is impossible.
9. Do not merge. The user reviews and merges.
```
