# Host HTTP Server (MCP + API at 127.0.0.1:4000) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One background Node process on the Windows host serves the MCP server over Streamable HTTP at `http://127.0.0.1:4000/mcp` and the read-only dashboard API on the same port. It starts hidden at logon. Docker keeps only Postgres, migrate and web.

**Architecture:**
- A new package `packages/server` composes the existing Fastify API (`buildApp`) with a `/mcp` route.
- The `/mcp` route is backed by an HTTP handler in `packages/mcp`: one `McpServer` plus one `StreamableHTTPServerTransport` per MCP session.
- Harness sessions are abandoned when the MCP session that last touched them ends, by DELETE or by idle timeout.
- A Windows Scheduled Task runs the bundle through a hidden VBS launcher.
- The stdio bundle stays as a fallback.

**Tech Stack:** Node 20+ (host: Node 26), TypeScript ESM, Fastify 5, `@modelcontextprotocol/sdk` 1.32.3 (pinned), Prisma 7.8 + adapter-pg, Vitest 2, tsup, Docker Compose, PowerShell ScheduledTasks module.

**Spec:** `docs/superpowers/specs/2026-12-21-harness-host-http-server-design.md`. It amends `docs/superpowers/specs/2026-12-21-harness-central-mcp-postgres-design.md`; every section of that spec not named in the amendment still binds.

## Global Constraints

- The server listens on `127.0.0.1` only, at port `${HARNESS_SERVER_PORT:-4000}`. MCP is at `/mcp` (POST/GET/DELETE); the API routes stay where they are.
- Allowed Host names (any port) on every route: `127.0.0.1`, `localhost`, `::1`, `host.docker.internal`. `harness-api` is dropped. Anything else gets 403.
- `/mcp` with an `Origin` header: it must be `http(s)://localhost`, `127.0.0.1` or `[::1]` (any port), else 403. No `Origin` header is allowed.
- An unknown `Mcp-Session-Id` gets 404.
- MCP session idle timeout: `HARNESS_MCP_IDLE_MINUTES`, default `120`.
- Log file: `<install dir>/logs/harness-server.log`. Rotate when it would exceed 5 MB, keeping one old copy (`harness-server.log.1`). `logs/` is gitignored.
- Scheduled Task:
  - name `HarnessServer`; trigger at logon of the current user; runs as the current user;
  - restart on failure every 1 minute (count 999); no execution time limit;
  - action `wscript.exe "<install>\scripts\server\harness-server.vbs" "<node.exe>" "<bundle>" "<log file>"`.
- Bundle: `packages/server/dist/harness-server.mjs`. It loads `<install>/.env` located from the bundle (same rule as `harness-mcp.mjs`).
- Docker compose:
  - no `harness-api`;
  - `harness-web` gets `HARNESS_API_BASE: http://host.docker.internal:4000` and `extra_hosts: ["host.docker.internal:host-gateway"]`, and loses its `depends_on: harness-api`;
  - `harness-postgres`, `harness-migrate` and the volume `harness-manager_harness_pg_data` are unchanged.
- Client config strings, exact:
  - Claude Code: `claude mcp add --transport http --scope user harness http://127.0.0.1:4000/mcp`
  - Cursor: `{"mcpServers":{"harness":{"url":"http://127.0.0.1:4000/mcp"}}}`
- The stdio bundle `packages/mcp/dist/harness-mcp.mjs` keeps working unchanged as a fallback.
- Implementer safety (every task):
  - never read, print or edit the repo-root `.env`; never touch `prisma/dev.db`;
  - never `docker compose down -v`, `docker volume rm` or `docker system prune`, and never touch containers outside this compose project;
  - **never register the Scheduled Task, and never run `claude mcp add` or edit `~/.cursor`/`~/.claude`**;
  - stop only processes you started, by PID;
  - no push or merge.

## Review Focus

1. A verify/check tool call that runs longer than 5 minutes over HTTP must not be cut off by a Node/Fastify request timeout. Task 3 pins `requestTimeout: 0`.
2. Port 4000 already in use (the old `harness-api` container, or a second server) → one clear log line naming the port, then exit code 1. It must not crash with a stack trace. Task 3 test.
3. Postgres down when the server starts at logon:
   - the server still starts and `/health` returns `{ ok: true, db: false }`;
   - MCP `initialize` works;
   - a tool call returns the DB-unavailable ERROR/WHY/FIX text.
   Task 3 smoke test.
4. An agent reconnects after a server restart or a 404, so a new MCP session touches the same worktree's harness session. Closing the *old* MCP session must not abandon the session the new one now owns. Task 2 test.
5. A browser page posting to `/mcp` with a foreign `Origin` or `Host` → 403, and no MCP session is created. Task 2 test.

---

### Task 1: Carry-in fixes from Plan 04 (Ruling P4-AD)

**Files:**
- Create: `packages/web/src/lib/live.ts`, `packages/web/src/lib/live.spec.ts`
- Modify: `packages/web/src/app/(global)/page.tsx:20`, `packages/web/src/app/repos/[id]/page.tsx:37`
- Modify: `scripts/lib/restore.ts:78-81`, `scripts/lib/restore.spec.ts`
- Create: `scripts/tsconfig.json`
- Modify: `package.json` (root `build` script)

**Interfaces:**
- Produces: `countLiveAgents(agents: Array<{ sessionId: string | null }>): number`, in `packages/web/src/lib/live.ts`.

- [ ] **Step 1: Write the failing tests**
  - `live.spec.ts` "counts only rows with an open session". Rows `[{sessionId:"s1",status:"working"},{sessionId:null,status:"paused"},{sessionId:null,status:"orphaned"},{sessionId:"s2",status:"quiet"}]` → `2`.
  - `restore.spec.ts` "refuses --db values psql would read as a connection string or option". For each of `dbname=harness`, `postgresql:///harness`, `postgres://u@h/harness`, `-x`, `a b` and `""`, `restore` returns `1`, never calls the backup or psql runners, and logs `invalid database name`.
  - `restore.spec.ts` "accepts plain names". `harness_restore_check` reaches the psql runner.
- [ ] **Step 2: Run** `pnpm exec vitest run --project web --project scripts`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement**
  - Both pages compute "Agents live" with `countLiveAgents`.
  - `restore()` accepts `--db` only if it matches `/^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/`.
  - `scripts/tsconfig.json` extends `../tsconfig.base.json` with `noEmit: true`, `types: ["node"]` and `include: ["**/*.ts"]`. Fix any type errors it reveals in `scripts/`.
  - Root `build` becomes `nx run-many -t build && tsc -p scripts`.
- [ ] **Step 4: Run** `pnpm exec vitest run --project web --project scripts`, then `pnpm exec tsc -p scripts`. Expected: PASS, and tsc prints nothing.
- [ ] **Step 5: Commit** `fix: count only session-backed agents as live; strict db:restore --db names; type-check scripts`

### Task 2: MCP over Streamable HTTP (`packages/mcp`)

**Files:**
- Create: `packages/core/src/net/hosts.ts` (+ export from `packages/core/src/index.ts`), `packages/core/src/net/hosts.spec.ts`
- Modify: `packages/api/src/app.ts`. Drop its private host code and use core's `isAllowedHost`. Update the `harness-api` case in `app.spec.ts` to `host.docker.internal`.
- Modify: `packages/core/src/services/sessions.ts`. Add `abandonIfOpen`, with a test in `repos-sessions.spec.ts`.
- Modify: `packages/mcp/src/server.ts`. Add the `onHarnessSession` option.
- Modify: `packages/mcp/src/tools/run-tool.ts:82`. The internal-error FIX text becomes: `retry; if it persists check the harness server log (logs/harness-server.log) or, for the stdio fallback, the client's MCP output`.
- Create: `packages/mcp/src/http.ts`, `packages/mcp/src/http.spec.ts`, `packages/mcp/src/lib.ts`
- Modify: `packages/mcp/package.json` (`"exports": { ".": "./src/lib.ts" }`), `tsconfig.base.json` (paths `@harness/mcp` → `packages/mcp/src/lib.ts`)

**Interfaces:**
- Produces (core):
  - `isAllowedHost(host: string | undefined): boolean`
  - `isAllowedOrigin(origin: string | undefined): boolean` (`undefined` → true)
  - `SessionService.abandonIfOpen(sessionId: string): Promise<boolean>`: open → `abandoned` with `endedAt`; returns whether it changed.
- Produces (mcp, all exported from `src/lib.ts`):
  - `createMcpServer(harness: Harness, opts?: { onHarnessSession?: (id: string) => void }): McpServer`. It passes `onHarnessSession` as `ToolContext.session`.
  - `interface McpHttpOptions { idleMs?: number; now?: () => number; sweepIntervalMs?: number }`
    - `idleMs` defaults to `HARNESS_MCP_IDLE_MINUTES` (default 120) × 60 000.
    - `sweepIntervalMs` defaults to 60 000; `0` means no timer.
  - `interface McpHttpHandler`:
    - `handle(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void>`
    - `sessionCount(): number`
    - `sweepIdle(): Promise<number>`
    - `close(): Promise<void>`
  - `createMcpHttpHandler(harness: Harness, opts?: McpHttpOptions): McpHttpHandler`
  - `loadRuntimeEnv`, `resolveInstallDir` (re-exported from `runtime.ts`)
- Behaviour:
  - Host and Origin are checked first: 403 `{"error":"forbidden host"}` / `{"error":"forbidden origin"}`, and no transport is created.
  - POST `initialize` without a session id creates a transport (`sessionIdGenerator: randomUUID`). On `onsessioninitialized` it stores `{ transport, server, lastSeen }`.
  - A request with an unknown session id → 404 JSON-RPC error.
  - Each request updates `lastSeen`.
  - `onHarnessSession(id)` records `lastOwner[id] = mcpSessionId` and adds `id` to that MCP session's `touched` set.
  - When an MCP session closes (DELETE, `sweepIdle`, or `close()`), it calls `abandonIfOpen(id)` for every touched `id` whose `lastOwner` is still this MCP session.

- [ ] **Step 1: Write the failing tests**
  - `hosts.spec.ts`:
    - `isAllowedHost` is true for `127.0.0.1:4000`, `localhost`, `[::1]:4000`, `::1` and `host.docker.internal:4000`;
    - `isAllowedHost` is false for `harness-api:4000`, `evil.example`, `localhost.evil.example`, `""` and `undefined`;
    - `isAllowedOrigin` is true for `undefined`, `http://localhost:3000`, `https://127.0.0.1` and `http://[::1]:8080`;
    - `isAllowedOrigin` is false for `http://evil.example`, `null` and `file://`.
  - `http.spec.ts`:
    - Setup: run the handler behind `node:http` on port 0, with a test DB (`createTestDb`) and a git fixture (`createGitRepo`). Use the SDK `Client` + `StreamableHTTPClientTransport`.
    - "initialize, list tools, call a tool": `tools/list` names equal `HARNESS_TOOL_NAMES`, and `harness_get_context` with `repoRoot` succeeds.
    - "two MCP sessions in two worktrees are isolated": each opens its own harness session. `terminateSession()` on A abandons only A's.
    - "DELETE abandons the harness sessions this MCP session owns".
    - "reconnect: closing the old MCP session keeps the session the new one now owns" (Review Focus 4). Client 1 opens worktree W; client 2 touches W; client 1 terminates → W's session is still `open`.
    - "idle MCP sessions are closed and their harness sessions abandoned". Use an injected `now` advanced past `idleMs`; `sweepIdle()` returns 1, `sessionCount()` becomes 0, the harness session is `abandoned`, and the next request with the old id gets 404.
    - "unknown session id → 404".
    - "foreign Origin → 403 and no session" (Review Focus 5): a raw `fetch` POST of an `initialize` body with `Origin: http://evil.example` gives 403 and `sessionCount()` stays 0. Same for `Host: evil.example`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project core --project mcp --project api`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the interfaces above. Use `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk/server/streamableHttp.js`. Leave the stdio `index.ts` unchanged apart from imports.
- [ ] **Step 4: Run** the same command plus `pnpm exec tsc --noEmit -p packages/mcp`, `-p packages/core` and `-p packages/api`. Expected: PASS, and the existing stdio `bundle.smoke.spec.ts` stays green.
- [ ] **Step 5: Commit** `feat(mcp): Streamable HTTP handler with per-session servers, idle close and ownership-aware abandon`

### Task 3: `packages/server` — the host process

**Files:**
- Create:
  - `packages/server/package.json` (`@harness/server`, `type: module`, `bin: { "harness-server": "dist/harness-server.mjs" }`, `build: tsup`; deps `@harness/core`, `@harness/api`, `@harness/mcp`, `fastify`)
  - `tsconfig.json`, `tsup.config.ts` (same shape as `packages/mcp/tsup.config.ts`, entry `{ "harness-server": "src/index.ts" }`)
  - `vitest.config.ts` (name `server`, with the core global-setup)
  - `src/server.ts`, `src/log.ts`, `src/index.ts`, `src/server.spec.ts`, `src/log.spec.ts`, `src/bundle.smoke.spec.ts`
  - `.gitignore` (`.smoke-dist/`)
- Modify: `packages/api/src/index.ts`. It becomes the library entry: `export { buildApp, type BuildAppOptions } from "./app.js";`, with no `main()`.
- Modify: `packages/api/src/app.ts`. `buildApp(harness, opts?: BuildAppOptions)` with `BuildAppOptions = { fastify?: FastifyServerOptions }`, merged over `{ logger: false }`.
- Modify: `packages/api/package.json` (`"exports": { ".": "./src/index.ts" }`), `tsconfig.base.json` (paths `@harness/api`), root `package.json`:
  - `postinstall`: `prisma generate && pnpm --filter @harness/mcp build && pnpm --filter @harness/server build`
  - `"server": "node packages/server/dist/harness-server.mjs"`

**Interfaces:**
- Consumes: `buildApp` (api), `createMcpHttpHandler`, `loadRuntimeEnv`, `resolveInstallDir` (mcp, Task 2).
- Produces:
  - `interface StartOptions { harness: Harness; port: number; host?: string /* default "127.0.0.1" */; mcp?: McpHttpOptions }`
  - `startServer(opts: StartOptions): Promise<{ url: string; close(): Promise<void> }>`
    - `close()` stops in this order: the MCP handler (abandons owned sessions), then Fastify, then `harness.shutdown()`, then `harness.sessions.abandonForPid(process.pid)`. Prisma disconnect is left to the caller.
    - It rejects with `HarnessServerError("port <n> on 127.0.0.1 is already in use")` on EADDRINUSE.
    - Fastify options: `requestTimeout: 0`, `connectionTimeout: 0`. `/mcp` is `app.all` → `reply.hijack()` → `handler.handle(req.raw, reply.raw, req.body)`.
  - `attachLogFile(file: string, maxBytes = 5 * 1024 * 1024): () => void`
    - It tees `process.stderr.write` into `file` (creating its directory) and returns a detach function.
    - Before a write that would exceed `maxBytes`, it renames `file` to `file + ".1"` (replacing any older copy) and starts a new file.
  - `index.ts` (`main`):
    - load env via `loadRuntimeEnv(resolveInstallDir(import.meta.url))`;
    - `--log <file>` → `attachLogFile`;
    - port from `HARNESS_SERVER_PORT` (default 4000);
    - `startServer`, then log `harness-server listening on http://127.0.0.1:<port> (MCP at /mcp)`;
    - start `harness.runs.sweepOrphans()` in the background (log and continue on failure);
    - SIGINT/SIGTERM → `close()` + `$disconnect` + exit 0;
    - `HarnessServerError` → log its message and exit 1, with no stack.

- [ ] **Step 1: Write the failing tests**
  - `server.spec.ts`:
    - "serves the API and MCP on one port": `GET /health` gives 200 `{ok:true, db:true}`; MCP `initialize` + `tools/list` over `/mcp`.
    - "no request timeout" (Review Focus 1): read the Fastify instance, or expose `startServer(...).timeouts`, and expect `requestTimeout === 0`.
    - "port in use" (Review Focus 2): occupy a port with `net.createServer().listen(0, "127.0.0.1")`, then `startServer` on that port rejects with message `port <n> on 127.0.0.1 is already in use`.
    - "close() abandons sessions and stops listening".
  - `log.spec.ts`:
    - with `maxBytes: 100`, writing 3 × 60-byte lines leaves `file.1` containing the first and `file` containing the last;
    - the directory is created;
    - detach restores `process.stderr.write`.
  - `bundle.smoke.spec.ts` builds into `.smoke-dist` (same pattern as `packages/mcp/src/bundle.smoke.spec.ts`), then spawns `node .smoke-dist/harness-server.mjs` with `HARNESS_SERVER_PORT` = a free port:
    - with the test DB URL: `/health` gives db:true; an HTTP MCP client initializes and calls `harness_get_context` with a git fixture's `repoRoot`; SIGTERM → exit 0;
    - Review Focus 3: with `HARNESS_DATABASE_URL=postgresql://harness:harness@127.0.0.1:1/none`, `/health` gives `{ok:true, db:false}`, MCP initialize succeeds, and `harness_get_context` returns text starting `ERROR:` that mentions the database;
    - with the port occupied: exit code 1 and stderr contains `already in use`.
- [ ] **Step 2: Run** `pnpm install && pnpm exec vitest run --project server`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `pnpm exec vitest run --project server --project api --project mcp` and `pnpm exec tsc --noEmit -p packages/server`. Expected: PASS. Also run `pnpm --filter @harness/server build`; expected: `packages/server/dist/harness-server.mjs` exists.
- [ ] **Step 5: Commit** `feat(server): host process serving the API and MCP over HTTP on 127.0.0.1:4000`

### Task 4: Docker without `harness-api`, and autostart at logon

**Files:**
- Modify: `docker-compose.yml`. Apply the Global Constraints compose line; do not use `build:` on a removed service.
- Modify: `Dockerfile`:
  - `COPY packages/server/package.json packages/server/` in the deps stage;
  - the default `CMD` must not reference `packages/api/src/index.ts`. Make it the web start used by compose.
- Create: `scripts/server/harness-server.vbs`. It takes args `nodePath bundlePath logPath`, runs `"<node>" "<bundle>" --log "<log>"` with window style 0 and wait = True, then `WScript.Quit` with the child's exit code.
- Create: `scripts/server.ts` (CLI: `install | uninstall | restart | status`), `scripts/lib/server-task.ts`, `scripts/lib/server-task.spec.ts`
- Modify: root `package.json` (`server:install`, `server:uninstall`, `server:restart`, `server:status` → `tsx scripts/server.ts <cmd>`), `.gitignore` (`logs/`)

**Interfaces:**
- Produces:
  - `TASK_NAME = "HarnessServer"`
  - `installScript(o: { nodePath: string; bundlePath: string; vbsPath: string; logPath: string }): string` returns PowerShell text that:
    - builds `New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"<vbs>" "<node>" "<bundle>" "<log>"'`;
    - adds `New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME`;
    - adds `New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew`;
    - runs `Register-ScheduledTask -TaskName HarnessServer ... -Force`, then `Start-ScheduledTask -TaskName HarnessServer`.
  - `uninstallScript(): string` (Stop + `Unregister-ScheduledTask -Confirm:$false`) and `restartScript(): string` (Stop + Start).
  - `runServerCommand(cmd, deps: { platform: NodeJS.Platform; runPowerShell(script: string): Promise<number>; fetchHealth(): Promise<unknown>; log; error; paths }): Promise<number>`
    - Non-`win32` `install`/`uninstall`/`restart` → exit 1 with `server:<cmd> is Windows-only; run "pnpm server" in a terminal instead`.
    - `status` prints the `/health` JSON, or `harness-server is not reachable at http://127.0.0.1:4000` with exit 1.
    - `install` fails with exit 1 and `run "pnpm install" first (it builds packages/server/dist/harness-server.mjs)` when the bundle is missing.
    - PowerShell runs as `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>` through spawn with an args array.

- [ ] **Step 1: Write the failing tests** in `server-task.spec.ts`:
  - `installScript` contains `-RestartCount 999`, `New-TimeSpan -Minutes 1`, `-AtLogOn`, `wscript.exe`, the quoted vbs, node, bundle and log paths, and `-TaskName HarnessServer`;
  - paths containing spaces and an apostrophe are quoted safely (single quotes doubled);
  - `runServerCommand("install")` on `linux` → 1 with the Windows-only message, and `runPowerShell` is never called;
  - a missing bundle → 1 with the message above;
  - `status` returns 0 with the health JSON when healthy, and 1 with the unreachable message when unreachable.
  - No test executes PowerShell.
- [ ] **Step 2: Run** `pnpm exec vitest run --project scripts`. Expected: FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Verify** (no Scheduled Task registration):
  1. Run `pnpm exec vitest run --project scripts` and `pnpm exec tsc -p scripts`. Expected: PASS.
  2. Run `docker compose up -d --build --remove-orphans`. Expected: migrate exits 0; `docker compose ps` lists postgres and web only; the old `harness-manager-harness-api-1` is gone; postgres still mounts `harness-manager_harness_pg_data`.
  3. Run `pnpm --filter @harness/server build`, then start `node packages/server/dist/harness-server.mjs --log <scratch>/harness-server.log` in the background and record its PID.
     - `curl http://127.0.0.1:4000/health` gives `{"ok":true,"db":true}`.
     - `curl -s http://127.0.0.1:3000/` renders the overview, with no "API unreachable": the web container is reaching the host through `host.docker.internal`.
     - `curl -H "Host: evil.example" http://127.0.0.1:4000/health` gives 403.
     - Stop the server by PID.
  4. Run `cscript //nologo scripts\server\harness-server.vbs` once by hand with the args, against a scratch log. It starts the server hidden and the log gets the listening line. Stop it by PID.
- [ ] **Step 5: Commit** `feat(docker): drop harness-api, web reaches the host server; Windows autostart scripts`

### Task 5: Docs, client config and final checkpoint

**Files:**
- Modify: `README.md`.
  - Setup: `pnpm install`, `docker compose up -d --build`, `pnpm server:install`.
  - Connect: the two client strings from Global Constraints.
  - stdio fallback: the old `node <bundle>` config, labelled fallback.
  - Server commands: `server:status`, `server:restart` (needed after changing PATH, the toolchain or `.env`, or after pulling new code), `server:uninstall`.
  - Log location; troubleshooting for port busy, server down and Docker Desktop not started.
  - Architecture diagram: the host server box with MCP + API; Docker with postgres + web.
- Modify: `.cursor/mcp.json` → `{"mcpServers":{"harness":{"url":"http://127.0.0.1:4000/mcp"}}}`.
- Modify: `docs/superpowers/specs/2026-12-21-harness-central-mcp-postgres-design.md`. The **Trạng thái** line appends `; §4.2, §5, §13.1, §14 thay một phần bởi 2026-12-21-harness-host-http-server-design.md`.
- Modify: `packages/mcp/src/instructions.ts` and `prompts.ts` only if they mention stdio, `node <bundle>` or "client output". If either changes, regenerate `docs/HARNESS_PROMPTS.md` with `pnpm docs:prompts`.

- [ ] **Step 1:** Make the doc edits above.
- [ ] **Step 2: Final checkpoint.** Run `pnpm install; pnpm test; pnpm build`. Expected: every project passes (core, mcp, api, web, scripts, server) and the builds succeed.
- [ ] **Step 3: Commit** `docs: run harness as a host HTTP server (MCP at 127.0.0.1:4000/mcp); stdio as fallback`
