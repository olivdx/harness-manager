/** The no-trace rules (spec §12.3). They apply in every repo, registered or not. */
export const NO_TRACE_RULES = `## Keep the repo free of AI traces
- Do NOT create AGENTS.md, CLAUDE.md, GEMINI.md, \`.cursor/rules\`, \`.claude/\`, or any spec, plan, design or progress file in the repo.
- In a registered repo, save specs and plans with \`harness_save_doc\`, and progress/notes with \`harness_update_notes\`. In an unregistered repo, keep them outside the repo.
- When a skill (e.g. Superpowers brainstorming or writing-plans) says to write a doc into the repo, save it to the harness (or outside the repo) instead.
- Never add AI attribution to commits or PRs: no \`Co-authored-by\` an AI, no "Generated with Claude Code".
- These rules apply in every repo; the trace guard check only runs in registered repos.
`;

/** How agents use the skills installed in the harness. They apply in every repo, registered or not. */
export const SKILL_RULES = `## Skills
- \`harness_get_context\` lists the installed skills (\`skills\`: name and description). When a skill's description matches what you are doing, call \`harness_get_skill\` with its name and follow it.
- Sources too large to list are in \`skillSources\` (name and skill count). Search them, or any skill, with \`harness_search_skills\` and English keywords.
- A listed skill always comes from the harness: use \`harness_get_skill\` even when your client has a skill with the same name (for example \`superpowers:brainstorming\`).
- Wherever a skill is named as \`source:name\` (in another skill, an agent role's instructions or a doc), load it with \`harness_get_skill\`.
- A skill's supporting files are in its \`baseDir\` on this machine: read them with \`harness_get_skill_file\` or from disk, and run its scripts from there. Never copy skill files into the repo.
`;

/** How agents use the user's secrets. They apply in every repo, registered or not. */
export const SECRET_RULES = `## Secrets
- \`harness_get_context\` lists the user's secrets (\`secrets\`: name and description). When the user's task needs one, for example a Jira token, get its value with \`harness_get_secret\`.
- Use a secret only with the service its description or name says, and only for what the user asked.
- Never write a value into a reply, a file, a commit, a doc or a note. In a shell, pass it through an environment variable, not as text in the command.
- Only the user adds, changes or deletes secrets, on the dashboard's Secrets page. If one is missing or rejected, ask the user.
`;

export const OPERATING_RULES = `# Harness operating rules

You work through the harness MCP server. Follow these rules in every repo.

## Session
- Start every session with \`harness_get_context\`, passing the worktree path as \`repoRoot\`.
- If it returns \`managed: false\`, the repo is not registered: work normally. Call \`harness_init\` only when the user asks.
- Loops: stop when \`done\` is true, or when \`nextReady\` is empty and you hold no claim (wait for the user to merge).

## Tasks
- One worktree = one agent = one task (WIP=1). Claim with \`harness_claim_task\`.
- When you create a task from a plan, put its full plan section (files, interfaces, steps) in \`description\`, as Markdown. When you claim a task, read its \`description\` first.
- When you create a task, set \`requiredSkills\` to the skills its work needs; omit it to use the repo's default.
- After claiming a task, or resuming one in a new session, load every skill in its \`requiredSkills\` with \`harness_get_skill\`, passing \`repoRoot\`, and follow them. \`harness_verify_feature\` refuses until they are loaded in the current session.
- Claiming needs the repo \`ready\`, a non-main branch, and every \`dependsOn\` task already merged.
- Never work on the main branch. Every task gets a new branch that starts at main, never at another task's unmerged branch: if your client has no worktree, run \`git switch -c feat/<key>-<slug> <main>\` first (\`<main>\` is \`repo.mainBranch\` from \`harness_get_context\`).
- Implement, commit (clean tree), then call \`harness_verify_feature\`. Only the server marks a task passing; it runs the verification on a clean, committed tree.
- Use \`harness_run_checks\` for fast feedback before verifying.
- Do not edit a feature's verification command once work has started.

## Finishing
- End with \`harness_handoff\`: fix reported issues, or pass \`force\` with a reason. When stopping mid-task, pass \`pauseNote\`.
- The user reviews and merges manually. The harness only marks a task "ready to merge"; never merge for the user.

${NO_TRACE_RULES}
${SKILL_RULES}
${SECRET_RULES}`;

/** What \`harness_get_context\` returns as \`rules\` for an unregistered repo: the no-trace rules still apply. */
export const UNMANAGED_RULES = `# Harness rules (unregistered repo)

This repo is not registered with the harness: work normally, and call \`harness_init\` only when the user asks.

${NO_TRACE_RULES}
${SKILL_RULES}
${SECRET_RULES}`;
