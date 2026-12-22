# Central Harness (MCP + PostgreSQL + parallel agents) — Implementation Plans (Index)

Source spec: [2026-12-21-harness-central-mcp-postgres-design.md](../specs/2026-12-21-harness-central-mcp-postgres-design.md)
Branch: `feat/central-mcp-postgres`

The work is split into 4 sequential plans along the package dependency chain
(`core` ← `mcp` / `api` ← `web`). Each plan ends at a green checkpoint for the
packages it owns.

| # | Plan | Builds | Prerequisite |
|---|------|--------|--------------|
| 01 | [Postgres foundation](2026-12-21-central-harness-01-postgres-foundation.md) | Postgres in compose, Prisma schema + migration, Prisma client, test DB + git fixtures, new errors/schemas, dead code removed | none |
| 02 | [Core domain](2026-12-21-central-harness-02-core-domain.md) | git inspection, rules, repos/sessions/knowledge, runner + cross-process queue, runs, features + claims, readiness/handoff checks, context, `createHarness` | 01 |
| 03 | [MCP server](2026-12-21-central-harness-03-mcp.md) | stdio server: tools, instructions, prompts, sessions per worktree, abandonment, E2E | 02 |
| 04 | [API, web, Docker, docs](2026-12-21-central-harness-04-api-web-docker.md) | read model, REST API, live dashboard, final compose + Dockerfile + backup, README | 02 (03 for the docs task) |
| 05 | [Host HTTP server](2026-12-21-central-harness-05-host-http-server.md) | one host process serving MCP (Streamable HTTP, `/mcp`) + API on 127.0.0.1:4000, Windows autostart, compose without `harness-api` (spec: [host HTTP server design](../specs/2026-12-21-harness-host-http-server-design.md)) | 04 |

Rulings made while executing Plans 01–05 (decisions taken on the user's behalf, with their cost if wrong): [central-harness-rulings](2026-12-21-central-harness-rulings.md).

## Broken window (expected)

Plan 01 replaces the Prisma schema, so the old `mcp`, `api` and `web` code stops
compiling until Plans 03 and 04 rebuild them. During Plans 01–02 run only the
core project: `pnpm exec vitest run --project core`. Plan 01 also removes the MCP
build from `postinstall` (Plan 03 restores it) so `pnpm install` keeps working.
The full `pnpm test && pnpm build` is the checkpoint of Plan 04.

## Prerequisite for every test run

Postgres must be up: `docker compose up -d harness-postgres` (added in Plan 01,
Task 1). Tests use database `harness_test` on the same server, one schema per test
file (Plan 01, Task 2).

## Cross-plan contract

Plans 03–04 consume `@harness/core`. Do not rename without updating the dependent
plans:

- `createHarness(deps): Harness` and the `Harness` services: `repos`, `sessions`,
  `features`, `runs`, `checks`, `knowledge`, `context` (Plan 02), `read` (Plan 04).
- `HarnessError` (`code`, `error`, `why`, `fix`, `toAgentText()`), `getPrisma`,
  `DEFAULT_DATABASE_URL`, `OPERATING_RULES`.
- Zod input schemas from `schemas/index.ts` (Plan 01, Task 3); MCP tools reuse them.
- `@harness/core/testing`: `createTestDb`, `createGitRepo` (Plan 01).
