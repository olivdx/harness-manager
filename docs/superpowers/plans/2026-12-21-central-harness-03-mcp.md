# Central Harness — Plan 03: MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Part 3 of 4.** Prerequisite: Plan 02. Postgres must be running.

**Goal:** Rebuild `@harness/mcp` as a stdio-only MCP server that exposes the spec's 22 tools, the operating rules as server `instructions`, 6 prompts, sessions per worktree with abandonment on disconnect — with no file written into any managed repo.

**Architecture:** Each tool is a `ToolDef` (name, description, Zod input shape, handler). A single wrapper validates input, resolves `repoRoot` (explicit argument, else the client's single MCP root), runs the handler, maps `HarnessError` to `isError` text, and records a `tool_call` event on the caller's session. `createMcpServer(harness)` registers tools, prompts and instructions; `index.ts` wires stdio, env loading from the install directory, and abandonment.

**Tech Stack:** `@modelcontextprotocol/sdk` (latest 1.x: `registerTool`, `registerPrompt`, `instructions`), Zod 3, tsup, Vitest.

**Spec:** [2026-12-21-harness-central-mcp-postgres-design.md](../specs/2026-12-21-harness-central-mcp-postgres-design.md) — §6.3, §7, §10, §11.2, §12, §13.1–13.2.

## Global Constraints

- stdio transport only; delete the HTTP transport and the `harness-http` bundle.
- Env comes from `<installDir>/.env`, where `installDir` is derived from the bundle's own location; no `--path`, cwd is irrelevant. Existing env vars win over `.env`.
- Tool results: success → one text block with pretty JSON; failure → `isError: true` with `HarnessError.toAgentText()`.
- Every tool takes optional `repoRoot` (absolute worktree path). Explicit `repoRoot` wins over MCP roots.
- Write tools require an open session (R6) except `harness_init`, `harness_relink`, `harness_get_context`.
- English agent-facing text. Windows launch: `node.exe` pointed straight at `packages/mcp/dist/harness-mcp.mjs`.

## Review Focus

1. Client sends no `repoRoot` and exposes several roots → `VALIDATION` error asking for `repoRoot`, never a guess (Task 2 test).
2. Tool called with unknown/extra fields or wrong types → Zod `VALIDATION` error text, not a crash (Task 2 test).
3. MCP process loses Postgres mid-session → tools answer `DB_UNAVAILABLE`, process stays up (Task 6 smoke test).
4. `harness_verify_feature` returns `status: "running"` → result carries a hint to call `harness_get_run` (Task 3 test).
5. Client disconnects with an open session → session becomes `abandoned`, claim kept (Task 6 smoke test).

## File Structure

```
packages/mcp/src/
├── runtime.ts            # resolveInstallDir, loadRuntimeEnv
├── roots.ts              # createRootResolver (explicit arg → single MCP root)
├── tools/types.ts        # ToolDef, ToolContext, ToolOutcome, ToolResult
├── tools/run-tool.ts     # invokeTool: validate → handler → events → result mapping
├── tools/repo-tools.ts   # init, relink, update_config, get_context, check_readiness, handoff
├── tools/feature-tools.ts# list/upsert/claim/release/reopen/mark_merged/verify/run_checks/get_run
├── tools/knowledge-tools.ts # notes, decisions, agents, docs
├── tools/index.ts        # ALL_TOOLS
├── instructions.ts       # INSTRUCTIONS
├── prompts.ts            # PROMPTS + registerPrompts
├── server.ts             # createMcpServer(harness)
└── index.ts              # stdio main
```

Delete: `tracing.ts`, `tracing.spec.ts`, `tracing-integration.spec.ts`, `http.ts`, old `server.ts`, `server.spec.ts`, `e2e.spec.ts`.

---

### Task 1: Package, runtime env and bundle

**Files:** Modify `packages/mcp/package.json`, `packages/mcp/tsup.config.ts`, `packages/mcp/vitest.config.ts`, root `package.json`; Rewrite `packages/mcp/src/runtime.ts`; Delete the files listed above; Test `packages/mcp/src/runtime.spec.ts`

**Interfaces:**
- Produces: `resolveInstallDir(moduleUrl: string): string` (three directories above the module's directory — works for `dist/harness-mcp.mjs` and `src/index.ts`); `loadRuntimeEnv(installDir: string): { databaseUrl: string; maxParallelRuns: number }` (dotenv from `<installDir>/.env` without override; `databaseUrl` = `HARNESS_DATABASE_URL` ?? `DEFAULT_DATABASE_URL`; `maxParallelRuns` = valid `HARNESS_MAX_PARALLEL_RUNS` ?? `defaultMaxParallelRuns()`).
- [ ] **Step 1: Package changes.** Remove `langfuse`; bump `@modelcontextprotocol/sdk` to latest 1.x; add `pg`, `@prisma/client@7.8.0`, `@prisma/adapter-pg@7.8.0` (the bundle keeps them external and must resolve them). tsup: single entry `{ "harness-mcp": "src/index.ts" }`, `external: [/^@prisma\//, "pg"]`, keep `noExternal: [/^@harness\//]` and the banner. vitest config: add `globalSetup: ["../core/src/testing/global-setup.ts"]`, `testTimeout: 60000`. Root `postinstall` back to `prisma generate && pnpm --filter @harness/mcp build`.
- [ ] **Step 2: Write failing tests:** `resolveInstallDir(pathToFileURL("/x/hm/packages/mcp/dist/harness-mcp.mjs").href)` → `/x/hm` (normalized); a temp install dir with `.env` containing `HARNESS_DATABASE_URL=postgresql://a@b:1/c` → returned `databaseUrl`; with the env var already set in `process.env` → the existing value wins; `HARNESS_MAX_PARALLEL_RUNS=abc` → falls back to the default.
- [ ] **Step 3: Run** `pnpm exec vitest run --project mcp packages/mcp/src/runtime.spec.ts` → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `refactor(mcp): stdio-only package, env from install dir, drop Langfuse and HTTP`

---

### Task 2: Tool framework and repo/session tools

**Files:** Create `packages/mcp/src/{roots.ts,tools/types.ts,tools/run-tool.ts,tools/repo-tools.ts,tools/index.ts}`; Test `packages/mcp/src/tools/repo-tools.spec.ts`

**Interfaces:**
- Consumes: `Harness`, `HarnessError`, schemas from `@harness/core`; `createTestDb`, `createGitRepo` from `@harness/core/testing`.
- Produces:
  - `interface ToolContext { harness: Harness; resolveRepoRoot(arg: string | undefined): Promise<string>; reportProgress(message: string): Promise<void> /* no-op when the request has no progressToken */ }`
  - `interface ToolOutcome { data: unknown; sessionId?: string }`
  - `interface ToolDef { name: string; description: string; input: z.ZodRawShape; refine?: z.ZodTypeAny /* refined schema re-checked after the strict parse, e.g. FeatureInputSchema */; handler(args: any, ctx: ToolContext): Promise<ToolOutcome> }`
  - `type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean }`
  - `invokeTool(defs: ToolDef[], name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult>` — `z.object(def.input).strict().safeParse`, then — when `def.refine` is set — `def.refine.safeParse` of the same args without `repoRoot` (either failure → `VALIDATION` text listing fields; refined schemas such as `FeatureInputSchema` / `HandoffInputSchema` are `ZodEffects` and have no `.shape`, so tools register their plain `…Object.shape` and pass the refined schema as `refine`); handler wrapped in `withDbErrors` (so a lost database always becomes `DB_UNAVAILABLE`), with `ctx.reportProgress("still working")` every 10 s until it settles (spec §11.1); `HarnessError` → `toAgentText()`; other errors → `ERROR: internal error / WHY: <message> / FIX: retry; if it persists check the harness MCP log in the client output`; when `outcome.sessionId` exists → `recordEvent(kind "tool_call", name, input = args, output = { ok }, ok, durationMs)`.
  - `createRootResolver(server: McpServer): (arg: string | undefined) => Promise<string>` — explicit `arg` wins; else, if the client advertises `roots`, `listRoots()` (cached, invalidated on `roots/list_changed`); exactly one `file://` root → its path; otherwise `VALIDATION` "repoRoot is required (absolute path of your worktree)".
  - `repoTools: ToolDef[]` with inputs (every shape also has `repoRoot: z.string().optional()`):

| Tool | Input (beyond `repoRoot`) | Handler |
| --- | --- | --- |
| `harness_init` | `RepoConfigInputSchema.shape` | `repos.init`; returns the repo |
| `harness_relink` | — | `repos.relink` |
| `harness_update_config` | `RepoConfigPatchSchema.shape` | `repos.require` → `sessions.requireOpen` → `repos.updateConfig` |
| `harness_get_context` | — | `context.getContext`; `sessionId` = returned session id |
| `harness_check_readiness` | — | `require` → `requireOpen` → `checks.readiness` |
| `harness_handoff` | `HandoffInputObject.shape` (+ `refine: HandoffInputSchema`) | `require` → `requireOpen` → `checks.handoff` |

  - Descriptions: `harness_get_context` says "Call first in every session when working in a git repo. Pass your worktree's absolute path as repoRoot."; each write tool names its preconditions.
  - `ALL_TOOLS` in `tools/index.ts` concatenates the three tool groups (this task adds `repoTools`).
- [ ] **Step 1: Write failing tests** (ctx with `resolveRepoRoot: async (a) => a!`): `harness_get_context` on an unregistered fixture → JSON `managed: false`; after `harness_init` (with `checkCommands: [{ name: "test", command: "node -e \"process.exit(0)\"" }]`) → `managed: true` and a `tool_call` event exists for that session; `harness_update_config` before `get_context` → error text starting `ERROR:` and containing `harness_get_context`; unknown field `foo` → `VALIDATION`; resolver with two roots and no arg → `VALIDATION` mentioning `repoRoot`; resolver with one root `file:///d:/w/app` → `d:/w/app`; handoff with an uncommitted file → JSON `clean: false`, issue `clean_tree`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project mcp packages/mcp/src/tools` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): tool framework, root resolution, repo and session tools`

---

### Task 3: Feature and run tools

**Files:** Create `packages/mcp/src/tools/feature-tools.ts`; Modify `packages/mcp/src/tools/index.ts`; Test `packages/mcp/src/tools/feature-tools.spec.ts`

**Interfaces:**
- Produces `featureTools: ToolDef[]` (all require an open session except `harness_list_features` and `harness_get_run`, which only require a registered repo):

| Tool | Input (beyond `repoRoot`) | Handler / result |
| --- | --- | --- |
| `harness_list_features` | `state?: FeatureState`, `ready?: boolean` | `features.list` |
| `harness_upsert_feature` | `FeatureInputObject.shape` (+ `refine: FeatureInputSchema`) | `features.upsert` |
| `harness_claim_task` | `key?: FeatureKey` | `features.claim` |
| `harness_release_task` | `key`, `to: "not_started" \| "blocked"`, `reason: string(min 1)` | `features.release` |
| `harness_reopen_feature` | `key`, `reason: string(min 1)` | `features.reopen` |
| `harness_mark_merged` | `key` | `features.markMerged` |
| `harness_verify_feature` | `key`, `waitSec?: int 1..600` (default 120) | `features.verify` → `{ run, feature, hint? }` |
| `harness_run_checks` | `waitSec?: int 1..600` (default 120) | start one `check` run per check command in the worktree; wait for each within the remaining budget → `{ runs: RunView[], hint? }`; no check commands → `INVALID_STATE` with FIX `harness_update_config` |
| `harness_get_run` | `runId: string` | `runs.get` |

  - `hint` values (exact): status `running`/`queued` → `"Still running. Call harness_get_run with this runId later."`; `passed` but feature still `active` and `run.dirty` → `"Verification passed on a dirty working tree. Commit your changes, then call harness_verify_feature again."`; `failed`/`timed_out` → `"See run.tail for the failure; fix it and verify again."`.
- [ ] **Step 1: Write failing tests** on a ready fixture repo with a worktree on `feat/f01`: claim → F01 `active`; verify with `waitSec: 1` on a 3 s verification → `hint` "Still running…", later `harness_get_run` → `passed` and F01 `passing`; verify with uncommitted `done.txt` → dirty hint; `harness_run_checks` with no check commands → `INVALID_STATE`; claim from the main checkout → `ON_MAIN_BRANCH` text; release without `reason` → `VALIDATION`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): feature, claim, verification and run tools`

---

### Task 4: Knowledge tools

**Files:** Create `packages/mcp/src/tools/knowledge-tools.ts`; Modify `packages/mcp/src/tools/index.ts`; Test `packages/mcp/src/tools/knowledge-tools.spec.ts`

**Interfaces:**
- Produces `knowledgeTools: ToolDef[]`: `harness_update_notes` (`NotesPatchSchema.shape`), `harness_add_decision` (`DecisionInputSchema.shape`), `harness_list_decisions` (`limit?: int 1..200`), `harness_upsert_agent` (`AgentInputSchema.shape`), `harness_save_doc` (`DocInputSchema.shape`), `harness_get_doc` (`slug`), `harness_list_docs` (`kind?: DocKind`). Writes require an open session; reads require a registered repo. `ALL_TOOLS.length === 22`.
- [ ] **Step 1: Write failing tests:** save then get a `plan` doc round-trips the body; `list_docs` omits bodies; `update_notes` add/remove works; `add_decision` duplicate key → error text; `ALL_TOOLS` names are unique and number 22.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): notes, decisions, agents and docs tools`

---

### Task 5: Instructions, prompts and server assembly

**Files:** Create `packages/mcp/src/{instructions.ts,prompts.ts,server.ts}`; Rewrite `packages/mcp/src/index.ts`; Test `packages/mcp/src/server.spec.ts`

**Interfaces:**
- Produces:
  - `INSTRUCTIONS: string` = a short header ("harness-manager: central harness for this machine's repos; all harness state lives here, never in the repo") + `OPERATING_RULES`.
  - `PROMPTS: Array<{ name: string; description: string; args: Record<string, z.ZodString | z.ZodOptional<z.ZodString>>; render(args: Record<string, string | undefined>): string }>` with names `harness-init`, `harness-start`, `harness-end`, `harness-plan` (arg `goal`), `harness-dispatch` (arg `maxWorkers`, default `"3"`), `harness-worker`. Content:
    - `harness-init`: confirm with the user first; `harness_init` with setup/check commands; ≥3 features with real verification and `dependsOn`; commit a baseline; `harness_check_readiness` until ready; no feature code in this session.
    - `harness-start`: `harness_get_context`; continue the worktree's claim (read `pauseNote`) or `harness_claim_task`; after the user merges anything, `harness_run_checks` on main.
    - `harness-end`: commit; `harness_verify_feature`; `harness_handoff`; fix issues, or `force` + `reason` only if impossible.
    - `harness-plan`: act as planner; save spec/plan with `harness_save_doc`; create features with verification and `dependsOn`; never write plan files into the repo.
    - `harness-dispatch`: `harness_get_context`, `harness_list_features` with `ready: true`; start up to `maxWorkers` workers, each in its own git worktree on its own branch, each given the `harness-worker` text. Claude Code: subagents with worktree isolation. Cursor: ask the user to open that many parallel agents with the `harness-worker` prompt. Then report the ready-to-merge list; never merge.
    - `harness-worker`: `harness_get_context` with this worktree's path; `harness_claim_task` without a key; implement; commit; `harness_verify_feature` until passing; `harness_handoff`.
  - `createMcpServer(harness: Harness): McpServer` — `new McpServer({ name: "harness-manager", version }, { instructions: INSTRUCTIONS })`; registers every `ALL_TOOLS` entry via `registerTool(name, { description, inputSchema: input }, (args, extra) => invokeTool(...))` with `ToolContext.resolveRepoRoot = createRootResolver(server)` and `reportProgress` sending `notifications/progress` for `extra._meta?.progressToken` (no-op without one); registers `PROMPTS` via `registerPrompt`.
  - `index.ts` main: `loadRuntimeEnv(resolveInstallDir(import.meta.url))` → `getPrisma(databaseUrl)` → `createHarness({ prisma, databaseUrl, maxParallelRuns })` → best-effort `runs.sweepOrphans()` → `createMcpServer` → `StdioServerTransport`; on transport close: `sessions.abandonForPid(process.pid)` (best-effort), `prisma.$disconnect()`, `process.exit(0)`. Startup must not crash when Postgres is down. Log to stderr only.
- [ ] **Step 1: Write failing tests** with the SDK's in-memory transport pair and a `Client`: `client.getInstructions()` contains `harness_get_context` and `Co-authored-by`; `listTools()` returns 22 tools; `listPrompts()` returns the 6 names; `getPrompt("harness-dispatch", { maxWorkers: "5" })` text contains `5`, `harness-worker` and `harness_list_features`; `getPrompt("harness-worker")` contains `harness_claim_task`, `harness_verify_feature`, `harness_handoff`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): instructions, prompts, server assembly and stdio entry`

---

### Task 6: End-to-end flow and bundle smoke test

**Files:** Test `packages/mcp/src/e2e.spec.ts`, `packages/mcp/src/bundle.smoke.spec.ts`

**Interfaces:**
- Consumes: everything above; `pnpm --filter @harness/mcp build` output.
- [ ] **Step 1: Write the E2E test** (spec §18, through `invokeTool` with one harness): fixture repo with a tracked `AGENTS.md` → `harness_init` (check command `node check.js`, where `check.js` exits 0) → `harness_get_context` → `harness_check_readiness` fails on `trace_files` → remove `AGENTS.md`, commit → readiness passes; upsert F01, F02 and F03 (`dependsOn: ["F01"]`), each verifying a file exists (e.g. `node -e "require('fs').accessSync('f01.txt')"`) → two worktrees on `feat/a` and `feat/b`, each `get_context` + `harness_claim_task` without key → they hold F01 and F02, F03 not claimable; worktree A: verify fails → commit `f01.txt` → verify → `passing` with `diffStat`; handoff on A with an uncommitted file, a committed `console.log(1)` in `x.js`, and a commit message carrying `Co-authored-by: Claude <noreply@anthropic.com>` → `clean: false` with `clean_tree`, `debug`, `trace_commits`; fix it by `git reset --soft <session startCommit>`, deleting the debug line and the stray file, and making one clean commit (no trailer) → F01 is now `stale` → verify again → handoff `clean: true`; merge `feat/a` into `main` with `git merge --no-ff` → `get_context` from main shows F01 `merged` and F03 in `nextReady`; a write tool before `get_context` in a fresh worktree → `NO_OPEN_SESSION`.
- [ ] **Step 2: Write the bundle smoke test:** build first (`execSync("pnpm --filter @harness/mcp build")` in `beforeAll`); spawn `node packages/mcp/dist/harness-mcp.mjs` with `StdioClientTransport` and `env: { ...process.env, HARNESS_DATABASE_URL: <test schema url> }`; `listTools` → 22; `harness_get_context` on a registered fixture → session open; `client.close()` → within 5 s that session's status is `abandoned` and its claim is still present. Second spawn with `HARNESS_DATABASE_URL` on port 1 → `harness_get_context` returns `isError` containing `docker compose up -d harness-postgres` and the process is still alive afterwards (`listTools` succeeds).
- [ ] **Step 3: Run** `pnpm exec vitest run --project mcp` → PASS (fix any gaps in Tasks 2–5 if not).
- [ ] **Step 4: Commit** `test(mcp): end-to-end parallel flow and stdio bundle smoke test`
