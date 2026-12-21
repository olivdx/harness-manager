export const OPERATING_RULES = `# Harness operating rules

You work through the harness MCP server. Follow these rules in every repo.

## Session
- Start every session with \`harness_get_context\`, passing the worktree path as \`repoRoot\`.
- If it returns \`managed: false\`, the repo is not registered: work normally. Call \`harness_init\` only when the user asks.
- Loops: \`harness_get_context\` returns \`done\` when there is nothing left to claim.

## Tasks
- One worktree = one agent = one task (WIP=1). Claim with \`harness_claim_task\`.
- Claiming needs the repo \`ready\`, a non-main branch, and every \`dependsOn\` task already merged.
- Never work on the main branch. Every task gets a new branch that starts at main, never at another task's unmerged branch: if your client has no worktree, run \`git switch -c feat/<key>-<slug> <main>\` first (\`<main>\` is \`repo.mainBranch\` from \`harness_get_context\`).
- Implement, commit (clean tree), then call \`harness_verify_feature\`. Only the server marks a task passing; it runs the verification on a clean, committed tree.
- Use \`harness_run_checks\` for fast feedback before verifying.
- Do not edit a feature's verification command once work has started.

## Finishing
- End with \`harness_handoff\`: fix reported issues, or pass \`force\` with a reason. When stopping mid-task, pass \`pauseNote\`.
- The user reviews and merges manually. The harness only marks a task "ready to merge"; never merge for the user.

## Keep the repo free of AI traces
- Do NOT create AGENTS.md, CLAUDE.md, GEMINI.md, \`.cursor/rules\`, \`.claude/\`, or any spec, plan, design or progress file in the repo.
- Save specs and plans with \`harness_save_doc\`, and progress/notes with \`harness_update_notes\`.
- When a skill (e.g. Superpowers brainstorming or writing-plans) says to write a doc into the repo, save it to the harness instead.
- Never add AI attribution to commits or PRs: no \`Co-authored-by\` an AI, no "Generated with Claude Code".
- These rules apply in every repo; the trace guard check only runs in registered repos.
`;
