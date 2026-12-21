# Central Harness — Plan 04: API, Dashboard, Docker, Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Part 4 of 4.** Prerequisite: Plan 02 (Tasks 1–6), Plan 03 (Task 7). Postgres must be running.

**Goal:** A read-only REST API over a core read model, a dark three-column live dashboard matching the reference screenshot (fonts and layout), the final Docker Compose stack with backups, and rewritten docs.

**Architecture:** `ReadService` in core turns rows into dashboard-ready shapes (counts, live status, run stats). Fastify exposes it under GET routes only. Next.js server components fetch the API; a tiny client `AutoRefresh` calls `router.refresh()` every 3 s. One `AppShell` (sidebar · top bar · main · right "Live" panel) wraps every page. Compose runs Postgres, a one-shot migrate, API and web; MCP stays on the host.

**Tech Stack:** Prisma 7, Fastify 5, Next.js 16 (App Router), React 19, Tailwind 4, `next/font/google` (Inter, Geist Mono), `lucide-react`, Vitest + Testing Library, Docker Compose.

**Spec:** [2026-12-21-harness-central-mcp-postgres-design.md](../specs/2026-12-21-harness-central-mcp-postgres-design.md) — §13, §14, §15 (incl. the style reference [assets/2026-12-21-dashboard-style-reference.png](../specs/assets/2026-12-21-dashboard-style-reference.png)), §16.

## Global Constraints

- API is GET-only; `POST /repos` and `/resync` are gone. Compose publishes API `127.0.0.1:4000`, web `127.0.0.1:3000`.
- Dashboard style per spec §15: dark three-column layout of the reference image; **Inter** for UI text, **Geist Mono** for uppercase spaced labels, table headers, chart axis labels, commands, branches and SHAs; ~12px radii; blue accent; dotted status pills. Take only style and layout from the image — never its product name, logo or copy.
- Live surfaces refresh every 3 s; a session is `working` if its last event is < 5 min old, `running_check` if it has a `queued`/`running` run, else `quiet`; an `active`/`blocked` claim with no open session is `orphaned`.
- Run stats are bucketed by UTC day; `failed` = `failed` + `timed_out` + `error`.
- Backups go to `backups/harness-YYYYMMDD-HHmm.sql.gz` (gitignored).
- REQUIRED SUB-SKILL for Task 4: load the `dataviz` skill before writing the chart or the stat cards.

## Review Focus

1. Repo with zero features, zero runs and zero sessions → every page renders empty states, no crash, chart shows an empty grid (Task 4 + 5 tests).
2. Very long behavior text, worktree path or command → truncated with ellipsis and a `title` tooltip, layout does not overflow (Task 3 test on `DataTable` cell).
3. API down when the web server renders → pages show an inline "API unreachable at <url>" state instead of the Next error page (Task 3 test on `get`).
4. `days` query other than 14/30 → API 400, not a 500 (Task 2 test).
5. Run output with ANSI escape codes → stripped before display (Task 5 test on `RunOutput`).

---

### Task 1: Read model in core

**Files:** Create `packages/core/src/services/read.ts`; Modify `packages/core/src/harness.ts`, `packages/core/src/index.ts`; Test `packages/core/src/services/read.spec.ts`

**Interfaces:**
- Produces `class ReadService` on `Harness.read` (dates are `Date`; the API serializes to ISO):
  - `liveStatus(i: { lastEventAt: Date | null; hasActiveRun: boolean; now: Date }): "working" | "running_check" | "quiet"` (exported pure function)
  - `listRepos(): Promise<RepoSummary[]>` — `RepoSummary = { id; name; description: string | null; status: RepoStatus; localPath: string; tasksDone: number /* passing + merged */; tasksTotal: number; agentsLive: number /* open sessions */; runsActive: number; readyToMerge: number; uncleanSessions: number; lastActivityAt: Date | null }`
  - `repo(id): Promise<RepoDetail | null>` — repo row with `hardConstraints: string[]`, `checkCommands: CheckCommand[]`, plus `queue: Record<FeatureState, number>`
  - `live(repoId?: string, now?: Date): Promise<{ agents: LiveAgent[]; runs: LiveRun[] }>` — `LiveAgent = { sessionId: string | null; repoId; repoName; worktreePath; branch: string | null; status: "working" | "running_check" | "quiet" | "orphaned"; claim: { key; behavior; state: FeatureState } | null; lastEvent: { name; at: Date; ok: boolean } | null; startedAt: Date | null }`; `LiveRun = { id; repoId; worktreePath; kind: RunKind; command; status: "queued" | "running"; elapsedMs: number; featureKey: string | null }`
  - `features(repoId): Promise<FeatureRow[]>` — `FeatureRow = { id; key; behavior; verification; state; dependsOn: string[]; claimWorktree; claimBranch; pauseNote; blockedReason; stale; regressed; verificationEdited: boolean; mergedAt; lastRun: { id; status: RunStatus; durationMs: number | null; finishedAt: Date | null } | null; passedRun: { id; commitSha; branch; diffStat: { files; insertions; deletions } | null } | null }`
  - `runStats(repoId, days: 14 | 30, now?: Date): Promise<Array<{ date: string /* YYYY-MM-DD UTC */; passed: number; failed: number }>>` — exactly `days` entries, oldest first, zeros included
  - `sessions(repoId)`, `session(id)` (with `events` ascending, `handoffReport`, `notes`), `run(id)` (full row + `featureKey`), `featureTimeline(featureId)` → `Array<{ at: Date; kind: "state_change" | "run"; label: string; runId?: string }>`, `notes(repoId)`, `decisions(repoId)`, `agents(repoId)`, `docs(repoId)`, `doc(repoId, slug)`.
- [ ] **Step 1: Write failing tests** (seed rows directly with Prisma): `liveStatus` boundaries (4m59s → `working`, 5m01s → `quiet`, active run → `running_check`); `listRepos` counts on a seeded repo (2 passing/merged of 5, 1 open session, 1 running run, 1 passing → `readyToMerge: 1`); `live()` returns an `orphaned` agent for an `active` claim whose worktree has no open session; `runStats(…, 14)` returns 14 days with a seeded passed + timed_out on the same day → `{ passed: 1, failed: 1 }`; `features()` sets `verificationEdited` from `verificationEditedAt`; empty repo → all lists empty, `runStats` all zeros.
- [ ] **Step 2: Run** `pnpm exec vitest run --project core packages/core/src/services/read.spec.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): read model for the dashboard`

---

### Task 2: REST API

**Files:** Rewrite `packages/api/src/app.ts`, `packages/api/src/index.ts`; Replace `packages/api/src/routes/repos.ts`; Create `packages/api/src/routes/global.ts`; Modify `packages/api/vitest.config.ts` (globalSetup like mcp); Rewrite `packages/api/src/app.spec.ts`

**Interfaces:**
- Produces `buildApp(harness: Harness): Promise<FastifyInstance>` and routes (all GET; unknown id → `404 { error: "<thing> not found" }`):
  - global: `/health` → `{ ok: true, db: boolean }`; `/live` → `live()`; `/sessions/:id`; `/runs/:id`; `/features/:id/timeline`
  - repo: `/repos`; `/repos/:id`; `/repos/:id/live`; `/repos/:id/features`; `/repos/:id/stats/runs?days=14|30` (default 14, else `400 { error: "days must be 14 or 30" }`); `/repos/:id/notes`; `/repos/:id/decisions`; `/repos/:id/agents`; `/repos/:id/docs`; `/repos/:id/docs/:slug`; `/repos/:id/sessions`
- `index.ts`: `createHarness({ prisma: getPrisma(), databaseUrl })` from `HARNESS_DATABASE_URL`; `HOST` default `127.0.0.1`, `PORT` default `4000`.
- [ ] **Step 1: Write failing tests** with `app.inject`: `/health` → `ok: true`; `/repos` lists a seeded repo with counts; `/repos/:id/stats/runs?days=7` → 400; `/repos/nope/features` → 404; `POST /repos` → 404; `/repos/:id/docs/:slug` → body included; `/live` returns an `agents` array.
- [ ] **Step 2: Run** `pnpm exec vitest run --project api` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): read-only REST API over the read model`

---

### Task 3: Dashboard foundation — theme, fonts, shell, primitives

**Files:**
- Modify: `packages/web/src/app/globals.css` (rewrite tokens), `packages/web/src/app/layout.tsx`, `packages/web/src/lib/api.ts` (rewrite types + fetchers)
- Create: `packages/web/src/components/shell/{AppShell,Sidebar,SidebarNav,RepoSwitcher,TopBar,SearchBox,RightPanel,AutoRefresh}.tsx`, `packages/web/src/components/ui/{StatCard,StatusPill,DataTable,MonoLabel,Button,EmptyState}.tsx`, `packages/web/src/lib/pill.ts`
- Rewrite: `packages/web/src/components/ui/Card.tsx`
- Delete: `PaperGrain.tsx`, `VineDivider.tsx`, `SectionHeading.tsx`, `RepoCard.tsx`, `FeatureBoard.tsx` (+ spec), `RepoConfig.tsx` (+ spec), `AgentList.tsx` (+ spec)
- Test: `packages/web/src/lib/pill.spec.ts`, `packages/web/src/lib/api.spec.ts` (rewrite), `packages/web/src/components/shell/shell.spec.tsx`, `packages/web/src/components/ui/DataTable.spec.tsx`

**Interfaces:**
- Produces:
  - Theme tokens in `globals.css` (`@theme`): `--color-bg`, `--color-panel`, `--color-panel-2`, `--color-border`, `--color-fg`, `--color-muted`, `--color-accent`, `--color-green`, `--color-blue`, `--color-amber`, `--color-red`, `--radius-card: 12px`; `--font-sans` (Inter) and `--font-mono` (Geist Mono) wired from `next/font/google` in `layout.tsx`. Sample colors from the reference image.
  - `lib/api.ts`: web-side copies of the Task 1 shapes with ISO-string dates; fetchers `listRepos`, `repo`, `live(repoId?)`, `features`, `runStats(id, days)`, `notes`, `decisions`, `agents`, `docs`, `doc`, `sessions`, `session`, `run`, `featureTimeline`; `get<T>` throws `ApiUnreachableError { url }` on network failure. `API_BASE = process.env.HARNESS_API_BASE ?? "http://127.0.0.1:4000"`.
  - `pillFor(kind: "feature" | "session" | "live" | "run" | "repo", value: string): { label: string; tone: "green" | "blue" | "amber" | "red" | "gray" }` with exactly: feature `not_started` Not started/gray, `active` Active/blue, `blocked` Blocked/amber, `passing` Ready to merge/green, `merged` Merged/gray · live `working` Working/blue, `running_check` Running/green, `quiet` Quiet/gray, `orphaned` Orphaned/amber · session `open` Open/blue, `clean` Clean/green, `unclean` Unclean/amber, `abandoned` Abandoned/red · run `queued` Queued/gray, `running` Running/green, `passed` Passed/green, `failed` Failed/red, `timed_out` Timed out/red, `error` Error/red · repo `ready` Ready/green, `initializing` Initializing/amber.
  - `StatusPill({ kind, value })` (dot + label, tone colors); `StatCard({ icon, label, value, caption, emphasis? })` (caption with an optional bold part, like "in the **last 30 days**"); `DataTable<T>({ columns: Array<{ key: string; header: string; align?: "left" | "right"; render(row: T): ReactNode; truncate?: boolean }>, rows: T[], empty: ReactNode })` — headers in Geist Mono uppercase; truncated cells get `title`; `MonoLabel`, `Button` (`variant: "default" | "ghost"`), `EmptyState({ icon, title, children })`.
  - `AppShell({ repos, activeRepoId?, breadcrumb, right, children })`: fixed sidebar ~240px, main column with `TopBar`, right panel ~360px; `Sidebar` shows "Harness" + `RepoSwitcher` (client, navigates to `/repos/<id>`), nav groups exactly: (no label) Overview `/`, Live `/live`; **REPO** Tasks, Ready to merge, Sessions; **KNOWLEDGE** Docs, Decisions, Agents (repo items disabled when no repo is active); bottom Config, Help (README link); footer card with active repo name + repo `StatusPill`. `SidebarNav` (client) highlights the item matching `usePathname()`. `TopBar` = breadcrumb · `SearchBox` (client; ⌘K / Ctrl+K focuses; Enter sets `?q=` on the current path) · "Live · 3s" dot. `AutoRefresh({ intervalMs = 3000 })` client component calling `router.refresh()`.
- [ ] **Step 1: Write failing tests:** every `pillFor` mapping above (table-driven); `get` against a closed port throws `ApiUnreachableError` with the URL; `SidebarNav` with mocked `usePathname` = `/repos/r1/merge` marks "Ready to merge" active (`aria-current="page"`); repo items render disabled without `activeRepoId`; `DataTable` truncating cell has `title` with the full text; empty rows render `empty`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project web` → FAIL. **Step 3: Implement**, comparing against the reference image at 1280px width. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): dark three-column shell, Inter + Geist Mono, UI primitives`

---

### Task 4: Repo overview page — stats, runs chart, tasks table, Live panel

**Files:**
- Create: `packages/web/src/app/repos/[id]/layout.tsx`, `packages/web/src/components/charts/RunsChart.tsx`, `packages/web/src/components/tasks/TasksTable.tsx`, `packages/web/src/components/live/LivePanel.tsx`
- Rewrite: `packages/web/src/app/repos/[id]/page.tsx`
- Test: `packages/web/src/components/charts/RunsChart.spec.tsx`, `packages/web/src/components/tasks/TasksTable.spec.tsx`, `packages/web/src/components/live/LivePanel.spec.tsx`

**Interfaces:**
- Consumes: Task 3 shell and primitives; fetchers `repo`, `features`, `runStats`, `live`, `listRepos`.
- Produces:
  - `repos/[id]/layout.tsx`: server layout fetching `listRepos()` + `live(id)`, rendering `AppShell` with `activeRepoId`, `right = <LivePanel data={live} />`, and `<AutoRefresh />`.
  - Page (spec §15 centre column): title = repo name + repo `StatusPill`, description underneath, ghost `Button` "Config" → `/repos/[id]/config`; two `StatCard`s — "Tasks done" `<tasksDone>/<tasksTotal>` caption "passing or merged", "Agents live" `<n>` caption "**<m>** checks running now"; `RunsChart`; `TasksTable` (filters by `?q=` on key/behavior, header buttons "All" / "Ready to merge" via `?filter=merge`).
  - `RunsChart({ data: Array<{ date; passed; failed }>, days: 14 | 30 })` (client): dot-matrix columns, one per day, stacked squares (passed in accent blue from the bottom, failed in gray above), y-axis ticks and x-axis dates in Geist Mono; legend toggles "Passed" / "Failed" hide a series; range select 14/30 navigates with `?days=`. Each square = `ceil(max / 12)` runs so the tallest column is ≤ 12 squares; an all-zero dataset renders the empty grid.
  - `TasksTable({ rows: FeatureRow[], q?: string, filter?: "all" | "merge" })`: columns TASK (state icon, key, behavior; truncate), status (`pillFor("feature")`, plus a small "stale"/"regressed" pill when set), BRANCH (mono), LAST RUN (duration + relative time, links `/runs/<id>`), DIFF (`+ins −del`, right-aligned).
  - `LivePanel({ data: { agents; runs } })`: header "Live"; agent rows (worktree folder name, branch mono, claim key + behavior, `pillFor("live")`, last event name + relative time); "Running" section with command (mono, truncated) and elapsed time; empty state: centred icon, "No agents running", copy-to-clipboard chips `harness-dispatch`, `harness-worker`, `harness-start`.
- [ ] **Step 1: Write failing tests:** `RunsChart` with 14 days renders 14 columns; toggling "Failed" removes failed squares; max 30 runs/day → no column taller than 12 squares; all zeros → 14 empty columns. `TasksTable` with `q: "login"` shows only matching rows; `filter: "merge"` shows only `passing`; diff cell shows `+12 −3`. `LivePanel` empty → "No agents running" and three chips; with an orphaned agent → "Orphaned" pill.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (dataviz skill loaded). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): repo overview with stats, runs chart, tasks table and Live panel`

---

### Task 5: Remaining pages

**Files:**
- Create: `packages/web/src/app/(global)/layout.tsx`, `(global)/page.tsx` (replaces `app/page.tsx`), `(global)/live/page.tsx`, `(global)/sessions/[id]/page.tsx`, `(global)/runs/[id]/page.tsx`; `app/repos/[id]/{tasks,merge,sessions,docs,decisions,agents,config}/page.tsx`, `app/repos/[id]/docs/[slug]/page.tsx`; components `tasks/TaskBoard.tsx`, `merge/ReadyToMergeTable.tsx`, `sessions/SessionTable.tsx`, `sessions/EventTimeline.tsx`, `sessions/HandoffIssues.tsx`, `runs/RunOutput.tsx`, `repos/RepoTable.tsx`
- Delete: `packages/web/src/app/page.tsx`
- Test: `packages/web/src/components/pages.spec.tsx`

**Interfaces:**
- Produces:
  - `(global)/layout.tsx`: `AppShell` without `activeRepoId`, right = global `LivePanel`, `AutoRefresh`.
  - `/`: StatCards "Repositories" `<n>` caption "**<k>** ready", "Agents live" `<n>`; `RepoTable` (REPO, STATUS, TASKS done/total, AGENTS, READY TO MERGE, LAST ACTIVITY; filters by `?q=`).
  - `/live`: full tables of `live()` agents and runs.
  - `TaskBoard({ rows, q })`: five columns Not started · Active · Blocked · Ready to merge · Merged.
  - `ReadyToMergeTable({ rows })`: KEY, BEHAVIOR, BRANCH (mono), COMMIT (short SHA, mono), DIFF, VERIFY (link to passed run).
  - `SessionTable`, `EventTimeline({ events })`, `HandoffIssues({ report })` (one row per issue: check, error, why, fix; "No issues" when empty; shows `forceReason` when present).
  - `RunOutput({ run })`: command, status pill, exit code, duration, branch, SHA, dirty flag; stdout/stderr tails in a mono block with ANSI codes stripped.
  - Docs list (kind, title, trigger) and doc detail (markdown rendered as preformatted text — no new dependency); decisions, agents and config pages as cards/tables in the new style (config shows hard constraints, setup/check commands, main branch, shell, local path).
- [ ] **Step 1: Write failing tests:** `TaskBoard` renders five column headers including "Merged"; `ReadyToMergeTable` shows short SHA (7 chars) and `+12 −3`; `HandoffIssues` with two issues renders both `fix` texts and with none renders "No issues"; `RunOutput` strips `"\u001b[31mFAIL\u001b[0m"` to `FAIL`; `RepoTable` with `q` filters by name.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `pnpm exec vitest run --project web` and `pnpm --filter @harness/web build` → PASS / build succeeds.
- [ ] **Step 5: Commit** `feat(web): overview, live, board, merge, sessions, runs, docs, decisions, agents, config pages`

---

### Task 6: Final Docker stack and backups

**Files:** Rewrite `Dockerfile`, `.dockerignore`; Modify `docker-compose.yml`, root `package.json`; Create `scripts/db-backup.ts`, `scripts/db-restore.ts`

**Interfaces:**
- Produces: compose services `harness-postgres` (from Plan 01), `harness-migrate` (image `harness-manager:local`, `pnpm exec prisma migrate deploy`, `HARNESS_DATABASE_URL=postgresql://harness:harness@harness-postgres:5432/harness`, depends on postgres healthy), `harness-api` (`HOST=0.0.0.0`, `PORT=4000`, internal DB URL, `127.0.0.1:4000:4000`, depends on migrate completed), `harness-web` (`HARNESS_API_BASE=http://harness-api:4000`, `127.0.0.1:3000:3000`). Multi-stage `Dockerfile` on Node LTS: deps (`pnpm install --frozen-lockfile`) → build (`prisma generate`, `pnpm --filter @harness/web build`) → runtime; no `python3 make g++`. Scripts: `"db:backup": "tsx scripts/db-backup.ts"` (`docker compose exec -T harness-postgres pg_dump -U harness harness` → gzip → `backups/harness-YYYYMMDD-HHmm.sql.gz`), `"db:restore": "tsx scripts/db-restore.ts"` (arg = file; gunzip → `docker compose exec -T harness-postgres psql -U harness harness`; refuses without a file argument).
- [ ] **Step 1: Implement.**
- [ ] **Step 2: Verify the stack**

Run: `docker compose up -d --build; curl.exe -s http://127.0.0.1:4000/health; curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:3000/`
Expected: `{"ok":true,"db":true}` then `200`.

- [ ] **Step 3: Verify backup and restore**

Run: `pnpm db:backup` → a new `backups/harness-*.sql.gz` exists and is non-empty; `pnpm db:restore` without an argument → exits non-zero with usage text; `pnpm db:restore backups/<that file>` → exits 0.

- [ ] **Step 4: Commit** `chore: final compose stack (postgres, migrate, api, web), slim image, db backup/restore`

---

### Task 7: Docs and final checkpoint

**Files:** Rewrite `README.md`, `docs/HARNESS_PROMPTS.md`; Modify `.cursor/mcp.json`, `docs/superpowers/specs/2026-06-07-harness-db-source-of-truth-design.md` (status line); Create `scripts/render-prompts.ts`; Test `packages/mcp/src/prompts-doc.spec.ts`

**Interfaces:**
- Consumes: `PROMPTS` (Plan 03, Task 5).
- Produces:
  - `README.md` (English): what it is; architecture diagram (spec §5); requirements (Node ≥ 20, pnpm 9, Docker); setup (`docker compose up -d`, `pnpm install`, `pnpm db:migrate` for host runs); user-level MCP setup for Cursor (`~/.cursor/mcp.json` with `node.exe` + absolute bundle path) and Claude Code (`claude mcp add --scope user harness -- node <path>/packages/mcp/dist/harness-mcp.mjs`); machine setup (global gitignore list from spec §13.3, turning off commit attribution in Claude Code and Cursor — check the current setting names); workflow (register only when wanted, `harness-init`, `harness-start`, `harness-end`); parallel agents (`harness-dispatch` / `harness-worker` in Claude Code and Cursor, agents must run locally, one worktree per agent); reviewing and merging manually (squash → `harness_mark_merged`); dashboard pages; backups; troubleshooting (Postgres down, `Connection closed` on Windows → `node.exe` + bundle, roots/`repoRoot`).
  - `scripts/render-prompts.ts` writes `docs/HARNESS_PROMPTS.md`: a short intro (how to invoke MCP prompts in Claude Code / Cursor) then each prompt's rendered text with default args, for clients without prompt support. Script: `"docs:prompts": "tsx scripts/render-prompts.ts"`.
  - `.cursor/mcp.json` args: `["${workspaceFolder}/packages/mcp/dist/harness-mcp.mjs"]` (no `--path`).
  - Old spec status line: `Superseded in part by 2026-12-21-harness-central-mcp-postgres-design.md`.
- [ ] **Step 1: Write the failing test** `prompts-doc.spec.ts`: rendering `PROMPTS` with the script's function equals the committed `docs/HARNESS_PROMPTS.md`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the script, run `pnpm docs:prompts`, write the README and the other edits.
- [ ] **Step 4: Final checkpoint**

Run: `pnpm install; pnpm test; pnpm build`
Expected: all projects (core, mcp, api, web) pass; builds succeed.

- [ ] **Step 5: Commit** `docs: README and prompts for the central harness; mark the 2026-06-07 spec superseded`
