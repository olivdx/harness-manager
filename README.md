# Harness Manager

A central harness for one developer. It has two parts:

- **The centre** (the harness server) is one process that stores everything in Postgres, holds the tools and rules, and makes every decision. It listens on `http://127.0.0.1:4000`.
- **`harness-mcp`** (the plug) runs on the machine where the code is. Each AI client (Claude Code, Cursor) starts its own copy and stops it again. The plug passes tool calls on to the centre, and reads git, runs verify commands and writes skill files on its machine when the centre asks. It needs only Node: no database and no Docker.

Each machine has one **key**, which tells the centre which machine a client works on. AI agents read and write all harness state **only through these MCP tools**. An API and a dark live dashboard show what every agent is doing; the API writes only skills (`/skills`), secrets (`/secrets`) and machines (`/machines`).

Managed repos stay free of AI traces: no `AGENTS.md`, `CLAUDE.md`, plan files or `.harness/` directory, and no AI commit trailers (the handoff trace guard flags them).

The harness never spawns agents. For parallel work your client starts N agents, one git worktree each. The harness marks finished features **ready to merge**, and you merge by hand.

## Architecture

![Harness architecture: on each machine with your code, Claude Code and Cursor each start their own harness-mcp, which connects to the centre over HTTP with the machine's key, runs git, verify and check commands in the worktrees and writes the skills to ~/.harness; the centre keeps its state in Postgres, reads the key for secrets from ~/.harness and fetches skills from GitHub; the dashboard runs in Docker, and you review and merge by hand](docs/assets/architecture.png)

For now the machine with your code and the centre are the same computer. To change the picture, open [architecture.excalidraw](docs/assets/architecture.excalidraw) in Excalidraw and export it as PNG over `docs/assets/architecture.png`.

## Requirements

- Node.js ≥ 20
- pnpm 9
- Docker (Docker Desktop on Windows)

## Setup

```bash
cp .env.example .env           # optional, see below
pnpm install                   # postinstall runs prisma generate and builds the harness-mcp and server bundles
docker compose up -d --build   # postgres :5434, migrations, dashboard :3000
pnpm server:install            # Windows: register the server to start at logon, and start it
```

Then give this machine a key and [connect your AI client](#connect-your-ai-client).

`.env` is optional: you need it only to change the Postgres credentials (`HARNESS_PG_USER`, `HARNESS_PG_PASSWORD`, `HARNESS_PG_DB`, default `harness`) or one of the server's variables [below](#running-the-server). Set the credentials **before the first `docker compose up`**: Postgres reads them only when it initialises an empty volume. If you change them, update `HARNESS_DATABASE_URL` to match.

`docker compose up` runs `harness-migrate` once, so the database is migrated for you. If you run the server or web on the host instead, apply migrations yourself with `pnpm db:migrate`.

Two bundles are built, by `pnpm install` or `pnpm build`:

| Bundle | Used by | Build only this one |
| --- | --- | --- |
| `packages/server/dist/harness-server.mjs` | the centre; needs this checkout | `pnpm --filter @harness/server build` |
| `packages/plug/dist/harness-mcp.mjs` | the AI clients; a single file that needs only Node. On Windows, `pnpm plug:install` makes `harness-mcp.exe` from it | `pnpm --filter @harness/plug build` |

After a rebuild, restart the server or the client: a running process keeps the old code. The `.exe` is not rebuilt by `pnpm install`: run `pnpm plug:install` again after an update.

### Running the server

The harness server runs **on the host**, not in Docker. It listens on `127.0.0.1:4000` (override the port with `HARNESS_SERVER_PORT`) and serves both the dashboard API and MCP (`/mcp`, Streamable HTTP). The dashboard container reaches it at `host.docker.internal:4000`.

| Command | What it does |
| --- | --- |
| `pnpm server` | Run the server in the foreground (any OS; stop it with Ctrl+C) |
| `pnpm server:install` | Windows: register the Scheduled Task `HarnessServer` (starts at logon, runs hidden; the launcher restarts the server 60 s after it exits with an error) and start it, then wait up to 15 s for `/health` |
| `pnpm server:status` | Print the server's `/health` answer, or fail if it is not reachable (any OS) |
| `pnpm server:restart` | Stop and start the server. Needed after changing PATH, the toolchain or `.env`, or after pulling new code (then run `pnpm build` first) |
| `pnpm server:uninstall` | Remove the Scheduled Task and stop the server |

`server:install`, `server:restart` and `server:uninstall` are Windows-only. On other systems, run `pnpm server` under your own service manager. `server:install` and `server:restart` print that the server is running, or fail with `did not come up within 15 s`.

Things to know about the Windows task:

- **Elevation.** If `pnpm server:install` prints "Access is denied", run it from an elevated terminal. The task still runs as you, with limited rights.
- **Node path.** `server:install` records the absolute path of the `node.exe` that ran it. After you move or upgrade Node (nvm, fnm, volta), run `server:install` again; `server:restart` is not enough.
- **PATH.** The server sees the environment from your logon, not PATH entries added in a shell profile. This matters for clients that connect without a key, whose verify and check commands run in the server. With `harness-mcp` they run in the environment that the AI client gave the plug.
- **Restart on failure.** The launcher (`scripts/server/harness-server.vbs`) writes a line to the log and starts the server again 60 s after it exits with an error. An exit with code 0 (a normal stop) ends it. To see this once: end the server's `node.exe` in Task Manager (Details tab: add the "Command line" column and pick the `node.exe` whose command line contains `harness-server.mjs`), then watch `logs/harness-server.log` and `pnpm server:status` for about a minute. Task Scheduler's own restart setting only covers a task that fails to launch.
- **Port range.** Windows can reserve ranges of ports (Hyper-V, WSL2). If the server cannot use its port, see Troubleshooting.

Log file: `logs/harness-server.log`, every line with an ISO timestamp. At 5 MB it is renamed to `logs/harness-server.log.1` (one old file is kept, replacing the previous one). When you run `pnpm server` by hand, output goes to the terminal.

Configuration is read from `<install dir>/.env`, found from the location of the bundle file (not from the current directory). Variables:

- `HARNESS_DATABASE_URL` — Postgres connection string (the default points at `localhost:5434`)
- `HARNESS_SERVER_PORT` — optional, port of the server (default `4000`). If you change it, also change the client URLs and `HARNESS_API_BASE` in `docker-compose.yml` (the dashboard container's target), then `docker compose up -d`. `pnpm server:status` and the health check of `server:install` read it from `.env`
- `HARNESS_MCP_IDLE_MINUTES` — optional, close an MCP session after this many idle minutes (default `120`). It applies to clients without a key; `harness-mcp` reports every 30 s and is dropped after 90 s of silence. A keyless client that closes without ending its session can show as a live agent until then. Sessions of a server that was killed (reboot, `server:restart`) are cleaned when the next server starts
- `HARNESS_ALLOW_KEYLESS` — optional. `0` refuses MCP clients without a key; unset or any other value allows them. See [Turn off connections without a key](#turn-off-connections-without-a-key)
- `HARNESS_MAX_PARALLEL_RUNS` — optional, cap on concurrent verify/check runs (default: half the CPUs) for clients without a key. `harness-mcp` does not read `.env`: set it in the client's `env` instead

The server accepts only the Host names `127.0.0.1`, `localhost`, `::1` and `host.docker.internal`, and rejects a foreign `Origin` on `/mcp` with 403.

**Do not expose the server beyond this machine**, for example with a tunnel, a proxy or a port forward. The dashboard and its API have no login: whoever reaches them can issue a key. Traffic is not encrypted, and whoever controls the centre can run commands on the connected machines. Using one centre from several computers is planned, not supported yet.

## Connect your AI client

Configure `harness-mcp` at user level so managed repos stay clean. The server must be running (`pnpm server:status`).

### 1. Get the key

Open the dashboard's **Machines** page (<http://127.0.0.1:3000/machines>).

- **For the computer the centre runs on**, use **New key** on the row that is already there, named after the computer. Do not use **Add machine** for it: the new entry would be a different machine, without the tasks, sessions and local repos of the existing one.
- **Add machine** creates another machine with its own key.

The page shows the key **once**, with a configuration to copy. The centre stores only a hash, so a lost key cannot be shown again, only replaced. All clients on a machine (Claude Code, Cursor) use the same key; the page lists each connected client by name under its machine.

### 2. Install `harness-mcp` (Windows)

```bash
pnpm plug:install
```

This builds `harness-mcp.exe` (about 100 MB, because it contains Node), puts it in `~/.local/bin` and adds that folder to your user PATH if it is not there. It needs Node 26 or newer to build. Run it again to update: clients can stay open, and use the new version after a restart. `pnpm plug:uninstall` removes the file; the folder and its PATH entry stay, because other programs use them.

If the folder was not on your PATH before, sign out of Windows and in again. Restarting only the client is not always enough: Windows can start it from a process that still has the old PATH.

### 3. Configure the client

Both clients use the same entry. Put it under the top-level `mcpServers` of:

- **Claude Code:** `~/.claude.json` (Windows: `%USERPROFILE%\.claude.json`)
- **Cursor:** `~/.cursor/mcp.json` (Windows: `%USERPROFILE%\.cursor\mcp.json`)

```json
{
  "mcpServers": {
    "harness": {
      "command": "harness-mcp",
      "env": {
        "HARNESS_KEY": "<KEY FROM THE MACHINES PAGE>"
      }
    }
  }
}
```

- If there is already a `harness` entry, **replace it**; do not add a second one.
- **Without the `.exe`** (macOS, Linux, or an older Node): use `"command": "node"` and `"args": ["<ABSOLUTE PATH>/packages/plug/dist/harness-mcp.mjs"]`. Write the path with forward slashes, also on Windows. If the client cannot find `node`, use its full path (for example `C:/Program Files/nodejs/node.exe`).
- Do not start it through `npx` or `pnpm exec`.
- Never put the key in a file that git tracks.

Then restart the client. The Machines page lists it as connected.

| Variable in `env` | Meaning |
| --- | --- |
| `HARNESS_KEY` | Required. This machine's key. Commands that the plug runs do not see it |
| `HARNESS_CENTRE_URL` | The centre's address, **without** `/mcp`. Default `http://127.0.0.1:4000` |
| `HARNESS_MAX_PARALLEL_RUNS` | Cap on concurrent verify/check runs on this machine. Default: half the CPUs. Use the same value in every client |
| `HARNESS_SKILLS_DIR` | Where skill files are written. Default `~/.harness/skills` |

**Trying out a second centre?** When a plug connects, it removes the skill files its centre does not know. With a different or empty database that empties `~/.harness/skills`. Set `HARNESS_SKILLS_DIR` to another folder, for the trial server and for its clients.

### Replace or revoke a key

- **New key** on the Machines page: the old key stops working at once and its clients are disconnected. The machine keeps its tasks and history. Put the new key in every client on that machine and restart them. Use this when a key leaked or was lost.
- **Revoke** ends the machine: its clients are disconnected, their running commands stop, and its `active` and `blocked` tasks go back to `not_started`. Its code, and its `passing` and `merged` tasks, stay as they are. A revoked machine cannot be restored; it can only be added again under another name.

**Do not revoke the computer the centre runs on** to replace its key; use **New key**. Its entry is built in and cannot be created again. The centre refuses to revoke it while clients without a key are allowed.

### Closing a client, or restarting the centre

- **Closing a client during a verify** stops the command. The run becomes `error`, and the task keeps its state and its claim: open the client again and verify again.
- **Restarting the centre** also stops running commands. The plug connects again by itself, so the client stays open. The harness session was closed, so the agent calls `harness_get_context` again; claims are kept.

### Turn off connections without a key

A client can still connect directly to `http://127.0.0.1:4000/mcp` without a key. It then works as the computer the centre runs on. This keeps existing setups working while you move them.

When every client uses `harness-mcp`, set this in `.env` and run `pnpm server:restart`:

```
HARNESS_ALLOW_KEYLESS=0
```

Clients without a key now get a 401 that points to the Machines page. The dashboard and its API are not affected. To allow such clients again, remove the line and restart.

### Moving from an older setup

- **A `url` entry** (`http://127.0.0.1:4000/mcp`) keeps working until you turn off connections without a key. Replace it with the entry above.
- **A `command` entry that starts `packages/mcp/dist/harness-mcp.mjs`** must be replaced. That program connected straight to Postgres and is no longer built; a file left over from an old build does not match the current database.
- If your checkout still has the old `harness-api` container, run `docker compose up -d --build --remove-orphans`; otherwise it keeps port 4000 and the server cannot start.

## How a repo is identified

A repo is its hosted project, read from the `origin` URL: `https://gitlab.com/team/app.git` and `git@gitlab.com:team/app.git` are both `gitlab.com/team/app`.

- All worktrees and clones of a project are one repo. Projects split from one git history, and forks with their own remote, are separate repos.
- Adding an `origin` later keeps the repo. If `origin` changes to another project, the harness asks: `harness_relink` when the project was renamed, `harness_init` when it is a new project.
- Without a hosted `origin`, a repo is its folder plus its root commit, on one machine. The same folder on another machine is another repo. After moving the folder or rewriting the history, use `harness_relink`.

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

`harness_init`, `harness_get_context`, `harness_check_readiness`, `harness_update_config`, `harness_relink`, `harness_run_checks`, `harness_upsert_feature`, `harness_list_features`, `harness_claim_task`, `harness_release_task`, `harness_verify_feature`, `harness_reopen_feature`, `harness_mark_merged`, `harness_handoff`, `harness_update_notes`, `harness_add_decision`, `harness_list_decisions`, `harness_upsert_agent`, `harness_save_doc`, `harness_get_doc`, `harness_list_docs`, `harness_get_run`, `harness_search_skills`, `harness_get_skill`, `harness_get_skill_file`, `harness_get_secret`.

`harness_get_context` lists the names and descriptions of your secrets, in every repo. `harness_get_secret` returns a value; agents cannot add, change or delete secrets. Values of 8 characters or more are replaced by `***NAME***` in the stored output of verify and check runs.

### Required skills

A task can name the skills (`source:name`) an agent must load before its work is verified, in `requiredSkills`. `harness_verify_feature` refuses until each one was loaded with `harness_get_skill` in the current session. It checks that they were loaded, not that they were followed. Set a repo's default for new tasks with `harness_update_config`; a task created with `requiredSkills: []` needs none. A required skill that you uninstall no longer blocks its tasks.

## Parallel agents

Run `harness-dispatch` in an orchestrator session. It lists ready features and starts up to N workers (default 3), each in its own git worktree on its own branch, each running the `harness-worker` prompt.

- **Claude Code:** launches subagents with worktree isolation.
- **Cursor:** asks you to open that many parallel agents and run `harness-worker` in each.
- **Agents must run locally.** Cloud agents cannot reach the local MCP server.
- **One worktree per agent**, and each passes its own worktree path as `repoRoot`.
- Claiming is atomic, so two agents never get the same task. Verify and check runs of one machine share a queue.

## Reviewing and merging

The harness never merges. The dashboard's **Ready to merge** page lists branches whose features pass verification, with commits and diff stats. Review and merge them yourself. A task whose verification command an agent changed carries an amber **Edited** flag (hover it for the current command): check that the command still proves the behavior before you merge.

A normal merge is detected by ancestry. A **squash merge is not detected**, so after squashing call `harness_mark_merged` for the feature. After merging, `harness-start` re-runs the checks on the main checkout to confirm main is still green.

## Dashboard

Open <http://127.0.0.1:3000>. Pages refresh every 3 seconds. The API is served by the host server at <http://127.0.0.1:4000>. Its routes are GET, except the ones that write `/skills`, `/secrets` and `/machines`.

| Page | Shows |
| --- | --- |
| `/` | All repos: status, done/total tasks, agents, ready to merge |
| `/live` | Running agents (worktree, branch, task, and its commits, changed files and last change, read from git every 15 seconds), paused or orphaned claims, and queued/running commands. **Quiet** means no harness call and no file change for 5 minutes |
| `/marketplace` | Skill sources: install, update and remove skills |
| `/secrets` | Secrets agents can read: add, edit, delete, last use. Values are never shown |
| `/machines` | Machines and their keys: add, new key, revoke; connected clients and tasks held |
| `/repos/[id]` | Repo overview: stats, verification-run chart, tasks table, Live panel |
| `/repos/[id]/tasks` | Task board by status |
| `/repos/[id]/merge` | Ready to merge: branch, commit, diff stat, verify output |
| `/repos/[id]/sessions`, `/sessions/[id]` | Sessions, event timeline, handoff report |
| `/runs/[id]` | A run's command, status and full output |
| `/repos/[id]/docs`, `/repos/[id]/docs/[slug]` | Specs, plans and topic docs |
| `/repos/[id]/decisions` | Decisions |
| `/repos/[id]/agents` | Agent roles |
| `/repos/[id]/config` | Local path, main branch, shell, remote, root commit; setup and check commands; hard constraints |

## Secrets

Tokens your agents need, for example for Jira, are kept in one list for the whole machine. Add, edit and delete them on the dashboard's **Secrets** page (`/secrets`). Say in the description which service a secret is for: agents choose by it.

Agents in every repo see the names and descriptions, and read a value with `harness_get_secret`. The value is then part of that agent's conversation, so store tokens that you can revoke.

**Key file.** Values are encrypted in the database. The key is `~/.harness/secret.key` (change the path with `HARNESS_SECRET_KEY_FILE`), created when you save the first secret. `pnpm db:backup` does not include it: keep a copy somewhere safe, apart from the database backups. Without the key the values are lost, and each secret must be entered again on the page.

**Import from vault-mcp.** The harness server must be running.

```bash
pnpm secrets:import-vault                # list the names in the vault, import nothing
pnpm secrets:import-vault JIRA_TOKEN     # import the names you choose
pnpm secrets:import-vault --all          # import all of them
```

It reads `secrets.yaml` in `VAULT_MCP_HOME` (default `~/.vault-mcp`). It never prints values, changes the vault file or overwrites a secret the harness already has. Names must be capital letters, digits and `_`; others are reported as failed. Afterwards, give each imported secret a proper description on the Secrets page.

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
pnpm test      # vitest, all projects (needs Postgres on 5434; server tests use ephemeral ports, never 4000)
pnpm build     # nx run-many -t build
pnpm docs:prompts   # regenerate docs/HARNESS_PROMPTS.md after editing prompts.ts
```

Packages: `packages/core` (domain logic), `packages/mcp` (MCP tools and prompts, and their HTTP endpoint), `packages/plug` (`harness-mcp`, what the AI clients start), `packages/api` (Fastify, dashboard API), `packages/server` (the centre: API + MCP over HTTP), `packages/web` (Next.js dashboard). The test `prompts-doc.spec.ts` fails if `docs/HARNESS_PROMPTS.md` is out of date.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Tools fail with a database error | Postgres is down. Run `docker compose up -d` and check `docker compose ps` (`harness-postgres` on 127.0.0.1:5434). `/health` reports `db:false` meanwhile. |
| MCP client reports a connection error, or the dashboard shows no data | The host server is down. Run `pnpm server:status`, then `pnpm server:restart`. Check `logs/harness-server.log`. |
| Port 4000 is busy | The server exits with a clear message in the log, and the launcher retries after 60 s. Free the port (or set `HARNESS_SERVER_PORT` in `.env`, then update the client URLs and `HARNESS_API_BASE` in `docker-compose.yml`), then `pnpm server:restart`. |
| Port 4000 is reserved by Windows | The log says the port "is not allowed (EACCES)". List the reserved ranges with `netsh int ipv4 show excludedportrange protocol=tcp`; if 4000 is inside one, choose a port outside every range with `HARNESS_SERVER_PORT` (and update the client URLs and `HARNESS_API_BASE`), then `pnpm server:restart`. |
| `pnpm server:install` says "Access is denied" | Run it from an elevated terminal. |
| The dashboard cannot load, or Docker commands fail | Docker Desktop is not started. Start it, then `docker compose up -d`. The server itself does not need Docker, but Postgres does. |
| Server still uses an old toolchain, PATH or `.env` | Run `pnpm server:restart`. |
| The client shows `Connection closed` or cannot start `harness` | `harness-mcp` could not start, or it exited because `HARNESS_KEY` is missing or `HARNESS_CENTRE_URL` is not an address (its message is in the client's MCP log). If `harness-mcp` is not found, run `pnpm plug:install`, then sign out of Windows and in again if the client still does not find it. |
| `this machine key is unknown, replaced or revoked` | Put the machine's current key in this client's configuration, or issue a **New key** on the Machines page, then restart the client. |
| `this centre only accepts clients with a machine key` | The client has no key and `HARNESS_ALLOW_KEYLESS=0` is set. [Configure `harness-mcp`](#connect-your-ai-client). |
| `This harness-mcp speaks protocol …` | The plug and the centre are of different versions. Run `pnpm build` and `pnpm plug:install` in an up-to-date checkout, `pnpm server:restart`, then restart the client. |
| Tools answer `harness-mcp could not reach the centre` | The server is down or `HARNESS_CENTRE_URL` is wrong. Run `pnpm server:status`. Once the server answers, call again: the plug reconnects by itself. After changing the configuration, restart the client. |
| The client only has the tool `harness_connection_status` | This machine has never reached the centre. Call the tool to see why. The other tools appear once the plug connects; if the client does not show them, restart it. |
| The client starts about 3 s slower | The centre is down: the plug waits that long, then starts with the tools it saw last time. |
| A tool answers that its call `may have been applied` | The connection was lost before the answer came. Check with `harness_list_features` or `harness_get_context` before repeating it. |
| Tools ask for an open session after a server restart | Expected: call `harness_get_context` again. |
| The harness acts on the wrong repo or session | Pass `repoRoot` (the worktree's absolute path) on every call. |
| Cloud agent cannot see the harness | Cloud agents cannot reach the local MCP. Run agents locally. |
| A squash-merged feature still shows "ready to merge" | Call `harness_mark_merged`. |
| Handoff flags a trace | A commit since the session's start contains an AI file or trailer; remove it from history before handing off. |
