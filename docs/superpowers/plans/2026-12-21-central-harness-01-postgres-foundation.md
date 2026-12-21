# Central Harness — Plan 01: Postgres Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Part 1 of 4.** Prerequisite: none. Read the [index](2026-12-21-central-harness-00-index.md) first (broken-window note).

**Goal:** Move `@harness/core` from SQLite to PostgreSQL with the spec's new schema, give every later task a Postgres test database and a real-git fixture, and replace the old error/schema layer.

**Architecture:** Postgres 17 runs in Docker on `127.0.0.1:5433`. Prisma v7 (`prisma-client` generator, `@prisma/adapter-pg`) is the only data access. Tests get one Postgres schema per test file inside database `harness_test`, migrated with `prisma migrate deploy`. Two invariants Prisma cannot express are partial unique indexes added by hand to the first migration.

**Tech Stack:** PostgreSQL 17, Prisma 7.8, `pg`, `@prisma/adapter-pg`, Zod 3, Vitest 2, git CLI.

**Spec:** [2026-12-21-harness-central-mcp-postgres-design.md](../specs/2026-12-21-harness-central-mcp-postgres-design.md) — §7 (identity), §8 (data model), §14 (Docker), §17 (errors), §18 (tests).

## Global Constraints

- Postgres image `postgres:17`, published `127.0.0.1:5433:5432`, volume `harness_pg_data`, default user/password/db `harness`.
- `HARNESS_DATABASE_URL` default `postgresql://harness:harness@localhost:5433/harness`.
- `HARNESS_TEST_DATABASE_URL` default `postgresql://harness:harness@localhost:5433/harness_test`.
- Agent-facing text is English; errors render as `ERROR: … / WHY: … / FIX: …`.
- The harness never writes files into a managed repo (tests may create temp repos).
- Every Prisma relation to `Repo` uses `onDelete: Cascade`.

## Review Focus

1. Two test files migrating in parallel → each gets its own schema; no "relation already exists" errors.
2. `HARNESS_DATABASE_URL` containing `?schema=` → client and `migrate deploy` both honor it.
3. Second `open` Session for the same `worktreePath` → rejected by the database, not only by app code.
4. A worktree claiming a second `active`/`blocked` feature → rejected by the database (partial unique index).
5. Temp git repo in a path with a space and Vietnamese characters (`hm repo dự án`) → fixture works (Task 3 test).

---

### Task 1: Postgres service in Docker Compose

**Files:**
- Modify: `docker-compose.yml` (full rewrite)
- Modify: `.env.example`, `.gitignore`

**Interfaces:**
- Produces: a healthy `harness-postgres` service reachable at `localhost:5433`.

- [ ] **Step 1: Rewrite `docker-compose.yml`** to contain only `harness-postgres` (`postgres:17`, `restart: unless-stopped`, env `POSTGRES_USER/PASSWORD/DB` from `${HARNESS_PG_USER:-harness}` / `${HARNESS_PG_PASSWORD:-harness}` / `${HARNESS_PG_DB:-harness}`, healthcheck `pg_isready -U ${HARNESS_PG_USER:-harness}` every 3s, port `127.0.0.1:5433:5432`, volume `harness_pg_data:/var/lib/postgresql/data`) and the `harness_pg_data` volume. Remove every Langfuse service, `clickhouse`, `minio`, `redis`, the Langfuse `postgres`, `harness-migrate`, `harness-api`, `harness-web`, `harness-mcp` and their volumes. (Plan 04 re-adds migrate/api/web.)

- [ ] **Step 2: Rewrite `.env.example`**: `HARNESS_DATABASE_URL`, `HARNESS_TEST_DATABASE_URL` (defaults above), `HARNESS_PG_USER/PASSWORD/DB=harness`, `HARNESS_MAX_PARALLEL_RUNS=` (empty = half the CPUs). Drop all `LANGFUSE_*` and `HARNESS_DB_URL`. Add `backups/` to `.gitignore`; drop the SQLite lines (`*.db`, `*.db-journal`, `prisma/dev.db`).

- [ ] **Step 3: Verify**

Run: `docker compose up -d harness-postgres; docker compose exec harness-postgres pg_isready -U harness`
Expected: `/var/run/postgresql:5432 - accepting connections`

- [ ] **Step 4: Commit**

```bash
git add docker-compose.yml .env.example .gitignore
git commit -m "chore: run harness Postgres in compose, drop Langfuse stack"
```

---

### Task 2: Postgres schema, migration, client and test database

**Files:**
- Modify: `prisma/schema.prisma` (full rewrite), `prisma.config.ts`, `package.json`, `packages/core/package.json`, `tsconfig.base.json`, `packages/core/src/db/client.ts`, `packages/core/vitest.config.ts`
- Create: `prisma/migrations/<timestamp>_init/migration.sql` (generated, then edited), `packages/core/src/testing/index.ts`, `packages/core/src/testing/test-db.ts`, `packages/core/src/testing/global-setup.ts`
- Test: `packages/core/src/db/schema.spec.ts`
- Delete: `packages/core/src/store/db-store.spec.ts`, `packages/core/src/service/harness-service.spec.ts` (old SQLite tests)

**Interfaces:**
- Produces:
  - `getPrisma(databaseUrl?: string): PrismaClient` — lazy singleton when no URL; reads `HARNESS_DATABASE_URL`, falls back to `DEFAULT_DATABASE_URL`; passes the URL's `schema` search param to `PrismaPg` (its `schema` option).
  - `DEFAULT_DATABASE_URL = "postgresql://harness:harness@localhost:5433/harness"`
  - `@harness/core/testing` → `createTestDb(): Promise<TestDb>` where `TestDb = { prisma: PrismaClient; url: string; dispose(): Promise<void> }`.
  - Vitest `globalSetup` file `packages/core/src/testing/global-setup.ts` that later packages' vitest configs also reference.

- [ ] **Step 1: Rewrite `prisma/schema.prisma`** exactly per spec §8 (enums `RepoStatus`, `FeatureState` incl. `merged`, `SessionStatus`, `DocKind`, `RunKind`, `RunStatus`, `EventKind`; models `Repo`, `Feature`, `Agent`, `Decision`, `RepoNotes`, `Document`, `Session`, `SessionEvent`, `VerificationRun`), `datasource db { provider = "postgresql" }`, same generator block as today. Add relations: every `repoId` → `Repo` with `onDelete: Cascade`; `SessionEvent.sessionId` → `Session` cascade; `VerificationRun.featureId` → `Feature` `onDelete: SetNull`; `Feature.passedRunId` → `VerificationRun` (`@relation("PassedRun")`, `onDelete: SetNull`). Add `@@index([repoId, state])` on `Feature`, `@@index([repoId, status])` on `Session`, `@@index([sessionId, at])` on `SessionEvent`. Put a schema comment above `Session` and `Feature` naming the hand-written partial indexes of Step 3 so a future `migrate dev` keeps them.

- [ ] **Step 2: Swap dependencies and config.** `packages/core/package.json`: remove `@prisma/adapter-better-sqlite3`, `better-sqlite3`, `@types/better-sqlite3`, `gray-matter`; add `@prisma/adapter-pg@7.8.0`, `pg`, `@types/pg` (dev); add export `"./testing": "./src/testing/index.ts"`. Root `package.json`: remove the `better-sqlite3` override; `postinstall` becomes `prisma generate` only (Plan 03 re-adds the MCP build); replace `prisma:push` with `"db:migrate": "prisma migrate deploy"`. `prisma.config.ts`: `url: process.env.HARNESS_DATABASE_URL ?? "postgresql://harness:harness@localhost:5433/harness"`. `tsconfig.base.json` paths: add `"@harness/core/testing": ["packages/core/src/testing/index.ts"]`. Run `pnpm install`.

- [ ] **Step 3: Generate and edit the first migration**

Run: `pnpm exec prisma migrate dev --name init --create-only`
Then append to the generated `migration.sql`:

```sql
-- At most one open session per worktree (spec §6.1, §8)
CREATE UNIQUE INDEX "Session_open_worktree_key" ON "Session"("worktreePath") WHERE "status" = 'open';
-- WIP=1 per worktree: one active/blocked claim per worktree (spec §9 R1)
CREATE UNIQUE INDEX "Feature_claim_wip_key" ON "Feature"("claimWorktree") WHERE "state" IN ('active', 'blocked');
```

Run: `pnpm exec prisma migrate deploy`
Expected: `All migrations have been successfully applied.`

- [ ] **Step 4: Implement `getPrisma` in `packages/core/src/db/client.ts`** with `PrismaPg` (signature above).

- [ ] **Step 5: Implement the test database helpers.** `global-setup.ts` connects with `pg` to the `HARNESS_TEST_DATABASE_URL` server's `harness` database and runs `CREATE DATABASE harness_test` if missing. `createTestDb()` builds schema name `t_<pid>_<8 random hex>`, runs `pnpm exec prisma migrate deploy` from the repo root with `HARNESS_DATABASE_URL=<test url>?schema=<name>`, returns `getPrisma(thatUrl)`; `dispose()` runs `DROP SCHEMA "<name>" CASCADE` then disconnects. Set `globalSetup` and `testTimeout: 30000` in `packages/core/vitest.config.ts`.

- [ ] **Step 6: Write the failing tests** in `packages/core/src/db/schema.spec.ts` (each test file: `beforeAll(createTestDb)`, `afterAll(dispose)`):

```ts
it("isolates schemas per test db", async () => {
  const other = await createTestDb();
  await db.prisma.repo.create({ data: repoData("aaa") });
  expect(await other.prisma.repo.count()).toBe(0);
  await other.dispose();
});
it("rejects a second open session for the same worktree", async () => {
  const repo = await db.prisma.repo.create({ data: repoData("bbb") });
  await db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") });
  await expect(db.prisma.session.create({ data: sessionData(repo.id, "d:/w/a") })).rejects.toThrow();
  await db.prisma.session.create({ data: { ...sessionData(repo.id, "d:/w/a"), status: "clean" } }); // closed ones are fine
});
it("rejects a second active/blocked claim for the same worktree", async () => {
  // F01 active + claimWorktree "d:/w/a" ok; F02 blocked + same worktree → throws; F03 passing + same worktree → ok
});
```

`repoData(rootCommit)` / `sessionData(repoId, path)` are local helpers filling required fields.

- [ ] **Step 7: Run tests**

Run: `pnpm exec vitest run --project core packages/core/src/db`
Expected: 3 passed.

- [ ] **Step 8: Commit**

```bash
git add prisma prisma.config.ts package.json pnpm-lock.yaml tsconfig.base.json packages/core
git commit -m "feat(core): PostgreSQL schema, migration with partial indexes, per-file test schemas"
```

---

### Task 3: New error type, input schemas, git fixture, dead code removal

**Files:**
- Modify: `packages/core/src/errors.ts`, `packages/core/src/schemas/index.ts`, `packages/core/src/index.ts`, `packages/core/src/testing/index.ts`
- Create: `packages/core/src/testing/git-fixture.ts`
- Test: `packages/core/src/errors.spec.ts` (rewrite), `packages/core/src/schemas/index.spec.ts` (rewrite), `packages/core/src/testing/git-fixture.spec.ts`
- Delete: `packages/core/src/codec/` (all), `packages/core/src/store/` (all), `packages/core/src/validators.ts`, `packages/core/src/validators.spec.ts`, `packages/core/src/service/harness-service.ts`, `scripts/cleanup-repos.ts`

**Interfaces:**
- Produces:
  - `type ErrorCode = "NOT_A_GIT_REPO" | "NO_COMMITS" | "REPO_NOT_REGISTERED" | "ALREADY_REGISTERED" | "NO_OPEN_SESSION" | "WIP_LIMIT" | "NOT_READY" | "ON_MAIN_BRANCH" | "DETACHED_HEAD" | "BRANCH_HAS_UNMERGED_TASK" | "TASK_NOT_CLAIMABLE" | "TASK_TAKEN" | "DEPENDENCIES_NOT_MERGED" | "VERIFICATION_LOCKED" | "TRIVIAL_VERIFICATION" | "INVALID_STATE" | "NOT_FOUND" | "DB_UNAVAILABLE" | "VALIDATION"`
  - `class HarnessError extends Error { readonly code: ErrorCode; readonly error: string; readonly why: string; readonly fix: string; constructor(init: { code: ErrorCode; error: string; why: string; fix: string }); toAgentText(): string }` — `message` equals `toAgentText()`.
  - Zod schemas + inferred types (names are the contract for Plans 02–03): `CheckCommandSchema` `{ name: string(min 1); command: string(min 1); timeoutSec?: int > 0; exclusive: boolean = false }`; `RepoConfigInputSchema` `{ name: string(min 1); description?; hardConstraints: string[] = []; setupCommand?; checkCommands: CheckCommand[] = []; mainBranch?; shell? }`; `RepoConfigPatchSchema` = `RepoConfigInputSchema.partial()` without defaults; `FeatureKeySchema` = `/^[A-Za-z0-9_-]{1,32}$/`; `FeatureInputSchema` `{ key; behavior: string(min 1); verification: string(min 1); dependsOn: FeatureKey[] = []; timeoutSec?: int > 0; exclusive: boolean = false; state: "not_started" | "blocked" = "not_started"; blockedReason? }` (refine: `blocked` requires `blockedReason`); `DecisionInputSchema` `{ key; date; title; rationale; rejected?; constraints? }`; `AgentInputSchema` `{ key; role; model?; tools: string[] = []; instructions }`; `DocInputSchema` `{ kind: "spec" | "plan" | "topic" | "note"; slug: /^[a-z0-9][a-z0-9-]{0,63}$/; title; body; trigger?; featureKeys: FeatureKey[] = [] }`; `NotesPatchSchema` `{ addKnownIssues?; removeKnownIssues?; addNextSteps?; removeNextSteps? }` (all `string[]`); `HandoffInputSchema` `{ summary: string(min 1); completed: string[] = []; nextSteps: string[] = []; knownIssues: string[] = []; testStatus?; pauseNote?; force: boolean = false; reason? }` (refine: `force` requires `reason`).
  - `@harness/core/testing` → `createGitRepo(opts?: { dirName?: string; defaultBranch?: string }): Promise<GitFixture>` where `GitFixture = { dir: string; commit(files: Record<string, string>, message: string): Promise<string /* sha */>; branch(name: string): Promise<void>; worktree(branch: string, dirName?: string): Promise<string /* path */>; git(args: string[], cwd?: string): Promise<string>; dispose(): Promise<void> }`. Uses `git init -b <defaultBranch ?? "main">`, a local `user.name`/`user.email`, and makes one initial commit.

- [ ] **Step 1: Write the failing tests**

```ts
// errors.spec.ts
it("renders ERROR / WHY / FIX", () => {
  const e = new HarnessError({ code: "WIP_LIMIT", error: "cannot claim F04", why: "this worktree already holds F02 (WIP=1)", fix: "verify F02, or release it with a reason" });
  expect(e.toAgentText()).toBe("ERROR: cannot claim F04\nWHY: this worktree already holds F02 (WIP=1)\nFIX: verify F02, or release it with a reason");
  expect(e.message).toBe(e.toAgentText());
});
// schemas/index.spec.ts
it("rejects bad feature keys and blocked without reason", () => {
  expect(FeatureInputSchema.safeParse({ key: "F 01", behavior: "b", verification: "v" }).success).toBe(false);
  expect(FeatureInputSchema.safeParse({ key: "F01", behavior: "b", verification: "v", state: "blocked" }).success).toBe(false);
});
it("handoff force requires a reason", () => {
  expect(HandoffInputSchema.safeParse({ summary: "s", force: true }).success).toBe(false);
});
// testing/git-fixture.spec.ts
it("creates a repo, commits and adds a worktree in a path with spaces and unicode", async () => {
  const repo = await createGitRepo({ dirName: "hm repo dự án" });
  const sha = await repo.commit({ "a.txt": "1" }, "add a");
  const wt = await repo.worktree("feat/x");
  expect(await repo.git(["rev-parse", "HEAD"], wt)).toBe(sha);
  await repo.dispose();
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run --project core packages/core/src/errors.spec.ts packages/core/src/schemas packages/core/src/testing`
Expected: FAIL (missing exports).

- [ ] **Step 3: Implement** `HarnessError`, the schemas and `createGitRepo` (signatures above); delete the listed dead files; `index.ts` exports `schemas`, `errors`, `db/client` only (Plan 02 adds the rest).

- [ ] **Step 4: Run tests**

Run: `pnpm exec vitest run --project core`
Expected: all core tests pass.

- [ ] **Step 5: Commit**

```bash
git add -A packages/core scripts
git commit -m "feat(core): ERROR/WHY/FIX errors, tool input schemas, git fixture; remove file-based codecs and SQLite store"
```
