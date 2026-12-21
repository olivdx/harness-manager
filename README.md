# Harness Manager

A central harness for one developer on one machine. AI agents (Claude Code, Cursor) read and write all harness state **only through a stdio MCP server** that runs on the host. State lives in Postgres. A read-only API and a dark live dashboard show what every agent is doing.

Managed repos stay free of AI traces: no `AGENTS.md`, `CLAUDE.md`, plan files or `.harness/` directory, and no AI commit trailers (the handoff trace guard flags them).

The harness never spawns agents. For parallel work your client starts N agents, one git worktree each. The harness marks finished features **ready to merge**, and you merge by hand.

## Architecture

```
┌──────────────────────────────── Your machine ─────────────────────────────────┐
│                                                                               │
│  Claude Code / Cursor                                                         │
│   ├─ orchestrator agent ─┐   main checkout (main branch)                      │
│   ├─ worker 1 ───────────┤   worktree A, own branch, holds task F01           │
│   ├─ worker 2 ───────────┤   worktree B, own branch, holds task F02           │
│   └─ worker N ───────────┤   …                                                │
│                          │ stdio (one MCP process per client session)         │
│                          ▼                                                    │
│                 harness MCP (Node, on the host)                               │
│                  ├─ claims tasks atomically (Postgres transaction)            │
│                  ├─ runs verify / checks in the right worktree (shared queue) │
│                  └─ records session events and heartbeats                     │
│                          │ postgresql://localhost:5434                        │
│  ┌──────────── Docker ───▼──────────────────────────────────────────────────┐ │
│  │  harness-postgres ◀── harness-api :4000 ◀── harness-web :3000            │ │
│  │  (volume harness_pg_data)     harness-migrate (runs once)                │ │
│  └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                               │
│  Browser ─▶ dashboard: who holds which task, what is running, what is ready   │
│  You ─▶ review and merge the "ready to merge" branches by hand                │
└───────────────────────────────────────────────────────────────────────────────┘
```

## Requirements

- Node.js ≥ 20
- pnpm 9
- Docker (Docker Desktop on Windows)

## Setup

```bash
cp .env.example .env           # optional, see below
docker compose up -d --build   # postgres :5434, api :4000, dashboard :3000
pnpm install                   # postinstall runs prisma generate and builds the MCP bundle
```

`.env` is optional: you need it only to change the Postgres credentials (`HARNESS_PG_USER`, `HARNESS_PG_PASSWORD`, `HARNESS_PG_DB`, default `harness`) or `HARNESS_MAX_PARALLEL_RUNS`. Set the credentials **before the first `docker compose up`**: Postgres reads them only when it initialises an empty volume. If you change them, update `HARNESS_DATABASE_URL` to match.

`docker compose up` runs `harness-migrate` once, so the database is migrated for you. If you run the API or web on the host instead of in Docker, apply migrations yourself with `pnpm db:migrate`.

The MCP bundle is `packages/mcp/dist/harness-mcp.mjs`. Rebuild it with `pnpm --filter @harness/mcp build` (or `pnpm build`).

Configuration is read from `<install dir>/.env`, found from the location of the bundle file (not from the current directory). Variables:

- `HARNESS_DATABASE_URL` — Postgres connection string (the default points at `localhost:5434`)
- `HARNESS_MAX_PARALLEL_RUNS` — optional, cap on concurrent verify/check runs

## Connect your AI client (user level)

Configure the MCP server at user level so managed repos stay clean. Point `node` directly at the bundle, using its **absolute path**.

**Cursor** — `~/.cursor/mcp.json` (Windows: `%USERPROFILE%\.cursor\mcp.json`):

```json
{
  "mcpServers": {
    "harness": {
      "command": "node",
      "args": ["<ABSOLUTE PATH>/packages/mcp/dist/harness-mcp.mjs"]
    }
  }
}
```

On Windows, if Cursor cannot find `node`, use the full path to `node.exe` as `command` (for example `C:/Program Files/nodejs/node.exe`).

**Claude Code:**

```bash
claude mcp add --scope user harness -- node <path>/packages/mcp/dist/harness-mcp.mjs
```

Do **not** use `pnpm exec` or `npx`: on Windows these are `.cmd` shims, which fail with `Connection closed`.

This repo's own `.cursor/mcp.json` already points at the bundle with `${workspaceFolder}`.

## One-time machine setup

**1. Global gitignore** — keep tool-generated files out of every repo without editing each `.gitignore`:

```bash
git config --global core.excludesFile ~/.gitignore_global
```

`~/.gitignore_global`:

```
.claude/
.cursor/
AGENTS.md
CLAUDE.md
```

**2. Turn off AI commit attribution.** Setting names change between versions; check them in your build.

- *Claude Code* ([settings reference](https://code.claude.com/docs/en/settings-reference.md)): in `~/.claude/settings.json` (Windows: `%USERPROFILE%\.claude\settings.json`):

  ```json
  { "attribution": { "commit": "", "pr": "" } }
  ```

  Optionally add `"sessionUrl": false`. `includeCoAuthoredBy` is deprecated since v2.0.62. After a test commit, check with `git log -1`.
- *Cursor* (no official docs page; based on Cursor staff replies): Cursor Settings → Agents → Attribution (older builds: Git & Pull Requests) → turn off **Commit Attribution** and **PR Attribution**. For the Cursor CLI, edit `~/.cursor/cli-config.json`:

  ```json
  { "attribution": { "attributeCommitsToAgent": false, "attributePRsToAgent": false } }
  ```

  After a test commit, check with `git log -1`. Cloud agents and the "Generate commit message" button may still add `Co-authored-by: Cursor` or `Made-with: Cursor`. The handoff trace guard flags both, so it is the backstop.

**3. Merging:** prefer squash merges, or rename the branch first — branch names generated by clients can leak into merge commits.

## Workflow

1. **Register a repo only when you want it.** Nothing is registered automatically. In the repo, run the `harness-init` prompt: it asks you first, registers the repo (`harness_init`), creates at least three verifiable features and checks readiness.
2. **Each work session:** `harness-start` (get context, continue or claim a task), implement, then `harness-end` (commit, verify, hand off).
3. Every session ends with `harness_handoff`. The trace guard scans commits since the session's start commit, so hand off every session.

Every harness call made from a worktree must pass `repoRoot` (that worktree's absolute path). The prompts say so.

### Prompts

| Prompt | Purpose |
| --- | --- |
| `harness-init` | Register this repo and plan its first features |
| `harness-start` | Start a work session in this worktree |
| `harness-end` | Finish the session: commit, verify, hand off |
| `harness-plan` (`goal`) | Plan a goal as specs and verifiable features |
| `harness-dispatch` (`maxWorkers`) | Start parallel workers on the ready features |
| `harness-worker` | Worker loop for one task in its own worktree |

In Claude Code they appear as `/mcp__harness__<name>`. For clients without prompt support, the rendered texts are in [docs/HARNESS_PROMPTS.md](docs/HARNESS_PROMPTS.md), generated by `pnpm docs:prompts`.

### Tools

`harness_init`, `harness_get_context`, `harness_check_readiness`, `harness_update_config`, `harness_relink`, `harness_run_checks`, `harness_upsert_feature`, `harness_list_features`, `harness_claim_task`, `harness_release_task`, `harness_verify_feature`, `harness_reopen_feature`, `harness_mark_merged`, `harness_handoff`, `harness_update_notes`, `harness_add_decision`, `harness_list_decisions`, `harness_upsert_agent`, `harness_save_doc`, `harness_get_doc`, `harness_list_docs`, `harness_get_run`.

## Parallel agents

Run `harness-dispatch` in an orchestrator session. It lists ready features and starts up to N workers (default 3), each in its own git worktree on its own branch, each running the `harness-worker` prompt.

- **Claude Code:** launches subagents with worktree isolation.
- **Cursor:** asks you to open that many parallel agents and run `harness-worker` in each.
- **Agents must run locally.** Cloud agents cannot reach the local MCP server.
- **One worktree per agent**, and each passes its own worktree path as `repoRoot`.
- Claiming is atomic, so two agents never get the same task. Verify and check runs share a queue.

## Reviewing and merging

The harness never merges. The dashboard's **Ready to merge** page lists branches whose features pass verification, with commits and diff stats. Review and merge them yourself. A task whose verification command an agent changed carries an amber **Edited** flag (hover it for the current command): check that the command still proves the behavior before you merge.

A normal merge is detected by ancestry. A **squash merge is not detected**, so after squashing call `harness_mark_merged` for the feature. After merging, `harness-start` re-runs the checks on the main checkout to confirm main is still green.

## Dashboard

Open <http://127.0.0.1:3000>. Pages refresh every 3 seconds. The API (GET only) is at <http://127.0.0.1:4000>.

| Page | Shows |
| --- | --- |
| `/` | All repos: status, done/total tasks, agents, ready to merge |
| `/live` | Running agents (worktree, branch, task), paused or orphaned claims, and queued/running commands |
| `/repos/[id]` | Repo overview: stats, verification-run chart, tasks table, Live panel |
| `/repos/[id]/tasks` | Task board by status |
| `/repos/[id]/merge` | Ready to merge: branch, commit, diff stat, verify output |
| `/repos/[id]/sessions`, `/sessions/[id]` | Sessions, event timeline, handoff report |
| `/runs/[id]` | A run's command, status and full output |
| `/repos/[id]/docs`, `/repos/[id]/docs/[slug]` | Specs, plans and topic docs |
| `/repos/[id]/decisions` | Decisions |
| `/repos/[id]/agents` | Agent roles |
| `/repos/[id]/config` | Local path, main branch, shell, remote, root commit; setup and check commands; hard constraints |

## Backups

Losing the database loses all context, so back it up.

```bash
pnpm db:backup                                  # writes backups/harness-YYYYMMDD-HHmm.sql.gz
pnpm db:restore backups/harness-YYYYMMDD-HHmm.sql.gz
pnpm db:restore <file> --db scratch             # restore into another database
```

**`db:restore` replaces the target database** (default: the live database, `HARNESS_PG_DB`, normally `harness`). Before restoring into the live database it takes a safety backup with `db:backup`, prints its path, and aborts if that backup fails. To try a backup safely, create a scratch database and pass `--db <name>` (no safety backup then). `db:backup` never overwrites: a second backup in the same minute fails and leaves the first untouched. The `backups/` folder is gitignored. Schedule `db:backup` yourself (Task Scheduler / cron).

## Development

```bash
pnpm test      # vitest, all projects (needs Postgres on 5434)
pnpm build     # nx run-many -t build
pnpm docs:prompts   # regenerate docs/HARNESS_PROMPTS.md after editing prompts.ts
```

Packages: `packages/core` (domain logic), `packages/mcp` (stdio MCP server), `packages/api` (Fastify, read-only), `packages/web` (Next.js dashboard). The test `prompts-doc.spec.ts` fails if `docs/HARNESS_PROMPTS.md` is out of date.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Tools fail with a database error | Postgres is down. Run `docker compose up -d` and check `docker compose ps` (`harness-postgres` on 127.0.0.1:5434). |
| MCP shows `Connection closed` (Windows) | The client could not spawn the server. Use `node` / the full `node.exe` path with the absolute bundle path; never `pnpm exec` or `npx`. Rebuild the bundle if missing. |
| The harness acts on the wrong repo or session | Pass `repoRoot` (the worktree's absolute path) on every call. |
| Cloud agent cannot see the harness | Cloud agents cannot reach the local MCP. Run agents locally. |
| A squash-merged feature still shows "ready to merge" | Call `harness_mark_merged`. |
| Handoff flags a trace | A commit since the session's start contains an AI file or trailer; remove it from history before handing off. |
