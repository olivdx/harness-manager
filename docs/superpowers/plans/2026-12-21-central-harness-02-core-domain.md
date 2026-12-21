# Central Harness — Plan 02: Core Domain Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Part 2 of 4.** Prerequisite: Plan 01. Postgres must be running (`docker compose up -d harness-postgres`).

**Goal:** Implement every harness rule from the spec inside `@harness/core` — repo/worktree identity from git, sessions per worktree, atomic task claims, server-run verification with a cross-process queue, readiness and handoff checks, and the `get_context` payload — behind one `createHarness()` facade.

**Architecture:** Services are classes over Prisma, composed by `createHarness`. Git is read with `git` subprocesses (`execFile`, never a shell). Commands the harness runs go through `runner/exec.ts` (shell, timeout, process-tree kill, 64 KB tails) gated by `runner/queue.ts` (Postgres advisory locks on a dedicated connection, so the gate works across MCP processes and releases itself if a process dies). Pure rules and scanners live in `domain/` with no I/O.

**Tech Stack:** TypeScript, Prisma 7 + `pg`, `tree-kill`, `picomatch`, Vitest, git CLI.

**Spec:** [2026-12-21-harness-central-mcp-postgres-design.md](../specs/2026-12-21-harness-central-mcp-postgres-design.md) — §6 (parallel model), §7, §9 (R1–R12), §11, §12.3–12.4.

## Global Constraints

- Default run timeout `600` s; tool wait `waitSec` default `120` s; stored tails max `65536` bytes each; agent sees the last `100` lines.
- `HARNESS_MAX_PARALLEL_RUNS` default `max(1, floor(os.availableParallelism() / 2))`.
- Repo key = oldest root commit (`git rev-list --max-parents=0 HEAD`). Worktree key = normalized `git rev-parse --show-toplevel`.
- Main branch resolution order: `Repo.mainBranch` → `origin/HEAD` → local `main` → local `master` → `main`.
- Agent-facing text is English, `HarnessError` (ERROR / WHY / FIX). Event recording never throws.
- The harness never writes into a managed repo; it only reads git state and runs stored commands there.

## Review Focus

1. `repoRoot` passed as `D:\Work\app\`, `d:/work/app` or `D:/Work/app` → same worktree key and the same session (Task 1 + Task 3 tests).
2. Repo whose default branch is `master` and has no remote → `master` is the main branch, so claiming on `master` is refused (Task 1 + Task 8 tests).
3. Worktree in detached HEAD → `inspectWorktree` returns `branch: null` and claim fails with `DETACHED_HEAD` (Task 8 test).
4. Verification printing ~1 MB → stored tail ≤ 65536 bytes, run still finishes (Task 5 test).
5. Database unreachable → services raise `HarnessError` `DB_UNAVAILABLE` whose FIX names `docker compose up -d harness-postgres` (Task 11 test).

## File Structure

```
packages/core/src/
├── git/git.ts            # git(cwd, args) subprocess wrapper
├── git/inspect.ts        # WorktreeInfo, main branch, ancestry, dirty, diffs, logs, tracked files
├── domain/rules.ts       # pure: trivial verification, editability, dependency cycles
├── domain/scan.ts        # pure: debug-line, trace-file, trace-commit scanners + defaults
├── domain/operating-rules.ts  # OPERATING_RULES text (MCP instructions + get_context)
├── domain/default-agents.ts   # DEFAULT_AGENTS seeded by init
├── services/events.ts    # recordEvent
├── services/liveness.ts  # isPidAlive
├── services/repos.ts     # RepoService
├── services/sessions.ts  # SessionService
├── services/knowledge.ts # decisions, agents, docs, notes
├── runner/exec.ts        # execCommand, TailBuffer, lastLines
├── runner/queue.ts       # acquireSlot (advisory locks)
├── services/runs.ts      # RunService
├── services/features.ts  # FeatureService (CRUD, claims, verify, git refresh)
├── services/checks.ts    # ChecksService (readiness, handoff)
├── services/context.ts   # ContextService (get_context payload)
└── harness.ts            # createHarness, Harness, HarnessDeps
```

Prisma model types (`Repo`, `Feature`, `Session`, `VerificationRun`, `RepoNotes`, …) come from `../generated/prisma/client.js`. All services take `deps: HarnessDeps` first:

```ts
export interface HarnessDeps { prisma: PrismaClient; databaseUrl: string; pid: number; maxParallelRuns: number; now: () => Date }
```

---

### Task 1: Git inspection

**Files:** Create `packages/core/src/git/git.ts`, `packages/core/src/git/inspect.ts`; Test `packages/core/src/git/inspect.spec.ts`

**Interfaces:**
- Produces:
  - `git(cwd: string, args: string[]): Promise<string>` — trimmed stdout; throws `GitCommandError { args: string[]; stderr: string; exitCode: number | null }`.
  - `normalizePath(p: string): string` — resolve, forward slashes, no trailing slash, lower-case drive letter on win32.
  - `interface WorktreeInfo { worktreePath: string; mainCheckoutPath: string; rootCommit: string; branch: string | null; headSha: string; remoteUrl: string | null }`
  - `inspectWorktree(repoRoot: string): Promise<WorktreeInfo>` — `NOT_A_GIT_REPO` / `NO_COMMITS` `HarnessError`s. `mainCheckoutPath` = parent of `git rev-parse --path-format=absolute --git-common-dir`.
  - `detectMainBranch(cwd: string, override: string | null): Promise<string>` (order in Global Constraints)
  - `isAncestor(cwd: string, commit: string, ref: string): Promise<boolean>`, `isDirty(cwd: string): Promise<boolean>`, `headOf(cwd: string): Promise<string>`, `currentBranch(cwd: string): Promise<string | null>`
  - `addedLines(cwd, from, to): Promise<Array<{ file: string; text: string }>>` (from `git diff --unified=0 from..to`, `+` lines only)
  - `commitMessages(cwd, from, to): Promise<Array<{ sha: string; message: string }>>`, `trackedFiles(cwd): Promise<string[]>`, `mergeBase(cwd, a, b): Promise<string>`, `diffStat(cwd, base, head): Promise<{ files: number; insertions: number; deletions: number }>` (`git diff --shortstat`)

- [ ] **Step 1: Write failing tests** (use `createGitRepo`):
  - `inspectWorktree` on main checkout and on a linked worktree → same `rootCommit`, same `mainCheckoutPath`, different `worktreePath`, worktree `branch` = `"feat/x"`.
  - path variants (`dir + "\\"`, upper-cased drive, backslashes) → identical `worktreePath` (skip drive cases off win32).
  - non-repo temp dir → throws code `NOT_A_GIT_REPO`; `git init` with no commit → `NO_COMMITS`.
  - detached HEAD (`git checkout --detach`) → `branch === null`.
  - `detectMainBranch` on a repo created with `defaultBranch: "master"` and no remote → `"master"`; override `"trunk"` → `"trunk"`.
  - `addedLines` after committing `console.log(1)` → contains `{ file: "a.js", text: "console.log(1)" }`; `diffStat` → `{ files: 1, insertions: 1, deletions: 0 }`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project core packages/core/src/git` → FAIL.
- [ ] **Step 3: Implement** the signatures above (`child_process.execFile("git", args, { cwd, maxBuffer: 64 MiB })`).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(core): git inspection for repo and worktree identity`

---

### Task 2: Pure rules, scanners, operating rules, default agents

**Files:** Create `packages/core/src/domain/{rules,scan,operating-rules,default-agents}.ts`; Test `packages/core/src/domain/domain.spec.ts`. Add dependency `picomatch` (+ `@types/picomatch`).

**Interfaces:**
- Produces:
  - `assertMeaningfulVerification(command: string): void` — `TRIVIAL_VERIFICATION` for: empty/whitespace, `true`, `:`, `exit 0`, and a lone `echo`/`printf`/`Write-Host`/`Write-Output` with no `|`, `;`, `&&`, `||`.
  - `assertEditable(current: Feature, nextVerification: string): void` — existing features are editable only in `not_started` / `blocked`; otherwise `VERIFICATION_LOCKED` if the verification differs, else `INVALID_STATE`.
  - `assertNoDependencyCycle(all: Array<{ key: string; dependsOn: string[] }>, key: string, dependsOn: string[]): void` — `VALIDATION` on self-dependency or cycle.
  - `type DebugPattern = { pattern: string; extensions?: string[] }`; `DEFAULT_DEBUG_PATTERNS: DebugPattern[]` = `console.log(` and `debugger` for `js,jsx,ts,tsx,mjs,cjs,vue,svelte`; `^\s*print\(` for `py`; `\b(TODO|FIXME)\b` for all files.
  - `DEFAULT_TRACE_FILE_GLOBS = ["**/AGENTS.md", "**/CLAUDE.md", "**/GEMINI.md", ".cursorrules", ".cursor/**", ".claude/**", ".github/copilot-instructions.md", "docs/superpowers/**"]`
  - `DEFAULT_TRACE_COMMIT_PATTERNS = ["^co-authored-by:.*(claude|cursor|copilot|anthropic|openai)", "generated with \\[claude code\\]"]` (case-insensitive, multiline)
  - `findDebugLines(lines: Array<{ file: string; text: string }>, patterns: DebugPattern[]): Array<{ file: string; text: string; pattern: string }>`
  - `findTraceFiles(files: string[], globs: string[]): string[]` (picomatch, `dot: true`)
  - `findTraceCommits(commits: Array<{ sha: string; message: string }>, patterns: string[]): Array<{ sha: string; line: string }>`
  - `OPERATING_RULES: string` — English, must cover: session start (`harness_get_context` first, pass the worktree path as `repoRoot`), one task per worktree via `harness_claim_task`, never work on the main branch, commit then `harness_verify_feature` (only the server marks passing), `harness_run_checks` for feedback, `harness_handoff` at the end (fix issues or `force` with a reason; `pauseNote` when stopping mid-task), user merges manually, register a repo only when the user asks, and the no-trace rules of spec §12.3 (no AGENTS.md / CLAUDE.md / `.cursor/rules` / spec, plan or progress files in the repo — use `harness_save_doc`; no AI attribution such as `Co-authored-by` in commits or PRs; skills that write docs into the repo save to the harness instead).
  - `DEFAULT_AGENTS: AgentInput[]` — keys `planner`, `coder`, `reviewer`, `architect`, adapted from the README's current four agents: plans and specs go to `harness_save_doc`; implementation uses `harness_claim_task` and `harness_verify_feature`.
- [ ] **Step 1: Write failing tests:** trivial list rejected and `"pnpm test"`, `"node check.js"`, `"echo x | grep x"` accepted; `assertEditable` on an `active` feature throws `VERIFICATION_LOCKED` when the command changes and `INVALID_STATE` when not; cycle `F01→F02→F01` throws; `findDebugLines` flags `console.log(` in `a.ts` but not in `a.md`, `print(` only in `.py`; `findTraceFiles(["src/AGENTS.md", ".claude/settings.local.json", "README.md"])` → first two; `findTraceCommits` flags `Co-Authored-By: Claude <x>` and `Co-authored-by: Cursor <y>`, not `Co-authored-by: Jane <z>`; `OPERATING_RULES` contains each tool name above plus `AGENTS.md` and `Co-authored-by`; `DEFAULT_AGENTS` keys match and no instruction contains `docs/superpowers` or `set_feature_passing`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project core packages/core/src/domain` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): harness rules, debug/trace scanners, operating rules, default agents`

---

### Task 3: Repos, sessions, events, liveness

**Files:** Create `packages/core/src/services/{events,liveness,repos,sessions}.ts`; Test `packages/core/src/services/repos-sessions.spec.ts`

**Interfaces:**
- Consumes: `inspectWorktree`, `detectMainBranch` (Task 1); `DEFAULT_AGENTS` (Task 2).
- Produces:
  - `recordEvent(prisma, sessionId: string, e: { kind: EventKind; name: string; input?: unknown; output?: unknown; ok: boolean; durationMs?: number }): Promise<void>` — never throws; a field whose JSON exceeds 4096 chars is stored as `{ truncated: true, preview: <first 4096 chars> }`.
  - `isPidAlive(pid: number): boolean` — `process.kill(pid, 0)`; `EPERM` counts as alive.
  - `class RepoService` — `init(repoRoot, input: RepoConfigInput): Promise<Repo>` (creates `Repo` with `localPath = mainCheckoutPath`, `RepoNotes`, `DEFAULT_AGENTS`; `ALREADY_REGISTERED` with FIX "use harness_update_config"); `resolve(repoRoot): Promise<{ info: WorktreeInfo; repo: Repo | null; relinkCandidate: Repo | null }>` (updates `localPath` when it moved; `relinkCandidate` = registered repo whose `localPath` equals `mainCheckoutPath` but whose `rootCommit` differs); `require(repoRoot): Promise<{ info: WorktreeInfo; repo: Repo }>` (`REPO_NOT_REGISTERED`; FIX says ask the user before `harness_init`, or `harness_relink` when a candidate exists); `relink(repoRoot): Promise<Repo>`; `updateConfig(repo, patch: RepoConfigPatch): Promise<Repo>`; `mainBranch(repo, info): Promise<string>`.
  - `class SessionService` — `openOrReuse(repo, info): Promise<{ session: Session; reused: boolean; previous: Session | null }>` (`previous` = latest closed session of this worktree; a unique-index race re-reads the winner); `requireOpen(repo, info): Promise<Session>` (`NO_OPEN_SESSION`, FIX "call harness_get_context first"; touches `lastSeenAt`/`pid`); `findOpen(repoId, worktreePath): Promise<Session | null>`; `close(sessionId, data: { status: "clean" | "unclean"; endCommit: string; summary: string; notes: object; handoffReport: object; forceReason?: string }): Promise<Session>`; `abandonForPid(pid): Promise<number>`; `sweepDead(repoId, isAlive = isPidAlive): Promise<number>` (skips `deps.pid`).
- [ ] **Step 1: Write failing tests:** init twice → `ALREADY_REGISTERED`; init seeds 4 agents and a `RepoNotes` row; resolve from a linked worktree → same repo; unregistered → `repo: null`; after rewriting history (`git checkout --orphan new && git commit` then rename to main) `resolve` gives `relinkCandidate` and `relink` updates `rootCommit`; `openOrReuse` twice → `reused: true` and same `startCommit`; open via `D:\…\` and `d:/…` variants → same session; two concurrent `openOrReuse` for one worktree → one session; `requireOpen` with none → `NO_OPEN_SESSION`; `abandonForPid` marks only that pid's sessions; `sweepDead` with `isAlive = () => false` abandons other-pid sessions; `recordEvent` with a 10 KB input stores `truncated: true` and with a closed DB does not throw.
- [ ] **Step 2: Run** `pnpm exec vitest run --project core packages/core/src/services/repos-sessions.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): repo registration by root commit, sessions per worktree, events`

---

### Task 4: Knowledge (decisions, agents, docs, notes)

**Files:** Create `packages/core/src/services/knowledge.ts`; Test `packages/core/src/services/knowledge.spec.ts`

**Interfaces:**
- Produces `class KnowledgeService`: `addDecision(repo, input: DecisionInput): Promise<Decision>` (duplicate key → `INVALID_STATE`); `listDecisions(repoId, limit = 50): Promise<Decision[]>` newest first; `upsertAgent(repo, input: AgentInput): Promise<Agent>` (create: omitted `tools` → `[]`; edit: an omitted optional field keeps its stored value); `listAgents(repoId): Promise<Agent[]>`; `saveDoc(repo, input: DocInput): Promise<Document>` (upsert by slug; create: omitted `featureKeys` → `[]`; edit: omitted optional fields keep their stored values); `getDoc(repoId, slug): Promise<Document>` (`NOT_FOUND`); `listDocs(repoId, kind?: DocKind): Promise<Array<{ slug; kind; title; trigger: string | null; updatedAt: Date }>>`; `getNotes(repoId): Promise<RepoNotes>`; `updateNotes(repo, patch: NotesPatch): Promise<RepoNotes>` — one transaction that locks the row (`SELECT … FOR UPDATE`), appends `add*` items not already present, removes exact `remove*` matches.
- [ ] **Step 1: Write failing tests:** decisions newest first and duplicate rejected; `saveDoc` twice with one slug keeps one row with the new body; `listDocs` has no `body`; 10 concurrent `updateNotes({ addNextSteps: ["s<i>"] })` → all 10 present; remove then add of the same item works.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): decisions, agents, docs and concurrency-safe repo notes`

---

### Task 5: Command runner

**Files:** Create `packages/core/src/runner/exec.ts`; Test `packages/core/src/runner/exec.spec.ts`. Add dependency `tree-kill`.

**Interfaces:**
- Produces: `TAIL_BYTES = 65536`; `class TailBuffer { constructor(maxBytes: number); push(chunk: Buffer): void; toString(): string }` (keeps the last `maxBytes`, decodes UTF-8 leniently); `lastLines(text: string, n: number): string`; `interface ExecOptions { command: string; cwd: string; shell: string | null; timeoutSec: number }`; `interface ExecResult { exitCode: number | null; timedOut: boolean; durationMs: number; stdoutTail: string; stderrTail: string }`; `execCommand(opts: ExecOptions): Promise<ExecResult>` — `spawn(command, { cwd, shell: shell ?? true })`; on timeout kill the whole tree (`tree-kill`, `SIGKILL`) and resolve with `timedOut: true`.
- [ ] **Step 1: Write failing tests** (commands via `node -e`): exit 0 and exit 3 → `exitCode` 0 / 3; stderr captured; `setTimeout(()=>{},60000)` with `timeoutSec: 1` → `timedOut: true` within 5 s and the child (and a grandchild spawned by it) is gone; printing 1 MB → `stdoutTail.length <= 65536` and ends with the last printed marker; cwd with a space and Vietnamese characters works; `lastLines("a\nb\nc", 2) === "b\nc"`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): command runner with timeout, tree kill and bounded tails`

---

### Task 6: Cross-process run queue

**Files:** Create `packages/core/src/runner/queue.ts`; Test `packages/core/src/runner/queue.spec.ts`

**Interfaces:**
- Produces: `interface SlotRequest { repoId: string; worktreePath: string; exclusive: boolean; maxParallel: number; pollMs?: number /* default 500 */ }`; `interface Slot { readonly backendPid: number /* pg backend pid of the slot connection */; release(): Promise<void> }`; `acquireSlot(connectionString: string, req: SlotRequest): Promise<Slot>`.

Algorithm (not determined by the signature): open a dedicated `pg.Client` per request and keep it for the slot's lifetime (advisory locks belong to the connection, and closing it — including on process death — releases them). Strip the `schema` search param from the connection string before handing it to `pg` and use it (default `public`) as the lock namespace `<ns>`: advisory locks are database-wide, so this keeps separate harness schemas (e.g. parallel test files) from contending. Loop: try in order (1) `pg_try_advisory_lock(hashtext('hm:<ns>:wt:' || worktreePath))`; (2) `exclusive ? pg_try_advisory_lock(hashtext('hm:<ns>:repo:' || repoId)) : pg_try_advisory_lock_shared(hashtext('hm:<ns>:repo:' || repoId))`; (3) for `i` in `0..maxParallel-1`, `pg_try_advisory_lock(hashtext('hm:<ns>:slot'), i)` until one succeeds. If any step fails, unlock what this attempt took, sleep `pollMs`, retry. `release()` = `client.end()`.

- [ ] **Step 1: Write failing tests:** `maxParallel: 1` → a second `acquireSlot` resolves only after the first `release()`; same worktree with `maxParallel: 4` → serialized; different worktrees with `maxParallel: 2` → both acquire at once; an `exclusive` request waits while a shared one for the same repo is held, and blocks new shared ones while held; terminating the first slot's backend without `release()` (simulated crash: `pg_terminate_backend(slot.backendPid)` from another connection) frees the slot; two different `?schema=` namespaces with `maxParallel: 1` do not block each other.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): cross-process run queue on Postgres advisory locks`

---

### Task 7: Run service

**Files:** Create `packages/core/src/services/runs.ts`; Test `packages/core/src/services/runs.spec.ts`

**Interfaces:**
- Consumes: `execCommand`, `lastLines`, `acquireSlot`, `recordEvent`, `isPidAlive`, git helpers.
- Produces:
  - `interface RunView { id: string; kind: RunKind; status: RunStatus; command: string; exitCode: number | null; durationMs: number | null; tail: string /* last 100 lines of stdout then stderr */; branch: string; commitSha: string; dirty: boolean }`
  - `interface StartRunRequest { repo: Repo; sessionId: string | null; worktreePath: string; kind: RunKind; command: string; timeoutSec: number; exclusive: boolean; featureId?: string; onFinished?: (run: VerificationRun) => Promise<void> }`
  - `class RunService` — `start(req): Promise<string>` (records `branch`/`commitSha`/`dirty` now, inserts `queued` with `pid = deps.pid`, then executes in the background: acquire slot → `running` → exec → `passed` / `failed` / `timed_out` (spawn error → `error`) → release slot → `onFinished` → `run` event when `sessionId`); `wait(runId, waitSec): Promise<RunView>` (if this process owns the run, await its in-flight promise — which includes `onFinished` — raced against `waitSec`; otherwise poll the row every 250 ms); `runToCompletion(req): Promise<VerificationRun>` (start + await, no time limit); `get(runId): Promise<RunView>` (`NOT_FOUND`); `sweepOrphans(isAlive = isPidAlive): Promise<number>` (`queued`/`running` rows of other dead pids → `error`); `static timeoutFor(featureOrCheck: { timeoutSec?: number | null }): number` → its value or `600`.
- [ ] **Step 1: Write failing tests** (git fixture repo + `node -e` commands): passing run → `status: "passed"`, `commitSha` = HEAD, `dirty: false`; with an uncommitted file → `dirty: true`; `wait(id, 1)` on a 3 s command → `status: "running"`, later `get` → `passed`; `onFinished` has completed when `wait` returns a terminal status; `sweepOrphans(() => false)` on a `running` row with another pid → `error`; `timeoutFor({})` → 600.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): run service with background execution and bounded waits`

---

### Task 8: Features — create, list, claim, release, reopen, mark merged

**Files:** Create `packages/core/src/services/features.ts`; Test `packages/core/src/services/features-claims.spec.ts`

**Interfaces:**
- Consumes: rules (Task 2), `RepoService.mainBranch`, `recordEvent`.
- Produces `class FeatureService` (constructor also takes `runs: RunService`, `repos: RepoService`):
  - `upsert(repo, session, input: FeatureInput): Promise<Feature>` — new feature: create with `input.state ?? "not_started"`, omitted `dependsOn` → `[]`, omitted `exclusive` → `false`; existing: `assertEditable`, never changes state, an omitted optional field (`dependsOn`, `exclusive`, `timeoutSec`) keeps its stored value, sets `verificationEditedAt` + `state_change` event when verification changes; always `assertMeaningfulVerification`, every `dependsOn` key must exist (`NOT_FOUND`), `assertNoDependencyCycle`.
  - `type FeatureView = Feature & { ready: boolean; lastRun: { id: string; status: RunStatus; finishedAt: Date | null; commitSha: string } | null }`
  - `list(repoId, filter?: { state?: FeatureState; ready?: boolean }): Promise<FeatureView[]>` ordered by `key`; `ready` = repo `ready` ∧ `not_started` ∧ every dependency `merged`.
  - `claim(repo, info, session, key?: string): Promise<Feature>` — order of checks: repo `ready` (`NOT_READY`), `info.branch` not null (`DETACHED_HEAD`), branch ≠ main (`ON_MAIN_BRANCH`, FIX `git switch -c feat/<key>-<slug>`), branch is not the `claimBranch` of a `passing` feature (`BRANCH_HAS_UNMERGED_TASK`), worktree holds no `active`/`blocked` (`WIP_LIMIT`). With `key`: must be `not_started` (`TASK_TAKEN` if `active`, else `TASK_NOT_CLAIMABLE`) with merged dependencies (`DEPENDENCIES_NOT_MERGED`). Without `key`: candidates = ready features by `key`. Claim each candidate with a conditional `updateMany({ where: { id, state: "not_started" }, data: { state: "active", claimWorktree, claimBranch, claimedAt, pauseNote: null } })`; `count === 0` → someone else won, try the next (with `key` → `TASK_TAKEN`); unique violation on `Feature_claim_wip_key` → `WIP_LIMIT`. None left → `TASK_NOT_CLAIMABLE`.
  - `release(repo, info, session, key, to: "not_started" | "blocked", reason: string): Promise<Feature>` — only the holding worktree; `blocked` keeps the claim and sets `blockedReason`; `not_started` clears claim fields.
  - `reopen(repo, session, key, reason): Promise<Feature>` — from `passing`/`merged` only; clears `passedRunId`, claim fields, `stale`, `regressed`, `mergedAt`.
  - `markMerged(repo, session, key): Promise<Feature>` — from `passing` only; clears claim fields, sets `mergedAt`.
  - Every state change writes a `state_change` event named `"<key>: <from>→<to>"`.
- [ ] **Step 1: Write failing tests:** creating with a dependency on a missing key → `NOT_FOUND`; editing an `active` feature's verification → `VERIFICATION_LOCKED`; claim before readiness → `NOT_READY` (set `status: "ready"` directly for the rest); claim on `main` → `ON_MAIN_BRANCH`; claim on `master` in a `master` repo → `ON_MAIN_BRANCH`; detached HEAD → `DETACHED_HEAD`; second claim in the same worktree → `WIP_LIMIT`; dependency not merged → `DEPENDENCIES_NOT_MERGED`, and `list({ ready: true })` excludes it; **race:** five worktrees call `claim` without a key at the same time against three ready features (two separate `PrismaClient`s to mimic two processes) → exactly three succeed with distinct keys, two get `TASK_NOT_CLAIMABLE`; release to `blocked` keeps `claimWorktree`; reopen from `merged` clears `passedRunId`; events recorded for each transition.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): task CRUD and atomic claims with WIP=1 per worktree`

---

### Task 9: Features — verify and git refresh

**Files:** Modify `packages/core/src/services/features.ts`; Test `packages/core/src/services/features-verify.spec.ts`

**Interfaces:**
- Produces on `FeatureService`:
  - `verify(repo, info, session, key, waitSec = 120): Promise<{ run: RunView; feature: Feature }>` — allowed when the feature is `active` and `claimWorktree === info.worktreePath`, or `passing` (re-check); else `INVALID_STATE`. Starts a `feature` run in `info.worktreePath` with `timeoutFor(feature)`, `feature.exclusive`, `onFinished = (run) => this.applyVerifyResult(feature.id, run)`; returns `runs.wait(...)` plus the re-read feature.
  - `applyVerifyResult(featureId, run: VerificationRun): Promise<void>` — `active` + `passed` + `!dirty` + `run.cwd === claimWorktree` → `passing` with `passedRunId`, `stale = false`, `regressed = false`, and on the run row `mergeBase` + `diffStat` against the main branch; `active` + `passed` + `dirty` → unchanged (the tool tells the agent to commit first); `passing` + `failed`/`timed_out` → `regressed = true`; `passing` + `passed` → `regressed = false`.
  - `refreshGitState(repo, info, sessionId?: string): Promise<void>` — (R12) `active`/`blocked` features whose `claimWorktree` directory no longer exists → `not_started`, claim cleared; `passing` features whose passed commit `isAncestor` of the main branch → `merged`, `mergedAt`, claim cleared; `passing` features whose `claimWorktree` exists, is still on `claimBranch`, and whose HEAD ≠ passed commit → `stale = true`.
- [ ] **Step 1: Write failing tests:** verification `node -e "require('fs').accessSync('done.txt')"`: fails before `done.txt` is committed (state stays `active`); passes after commit → `passing`, run has `diffStat.files >= 1`; passes with `done.txt` present but uncommitted → stays `active`, `run.dirty === true`; verifying from another worktree → `INVALID_STATE`; re-verify a `passing` feature after deleting the file → `regressed: true`; merge the branch into `main` (`git merge --no-ff`) then `refreshGitState` → `merged`; new commit on the branch after pass → `stale: true`; remove the worktree (`git worktree remove --force`) while `active` → `not_started`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): server-run verification, merge/stale/missing-worktree detection`

---

### Task 10: Readiness and handoff checks

**Files:** Create `packages/core/src/services/checks.ts`; Test `packages/core/src/services/checks.spec.ts`

**Interfaces:**
- Produces:
  - `type IssueCheck = "setup" | "checks" | "features" | "clean_tree" | "claim" | "stale" | "debug" | "trace_files" | "trace_commits"`; `interface Issue { check: IssueCheck; error: string; why: string; fix: string }`
  - `class ChecksService` (takes `runs`, `features`, `repos`, `sessions`):
    - `quickReadiness(repo): Promise<{ ready: boolean; missing: string[] }>` — no commands run: status, ≥1 check command, ≥3 features each passing `assertMeaningfulVerification`.
    - `readiness(repo, info, session): Promise<{ ready: boolean; issues: Issue[]; runIds: string[] }>` — spec §11.3 items 1–5 in order (setup via `runToCompletion` kind `setup`; each check command kind `check`; ≥3 valid features; `!isDirty`; `findTraceFiles(trackedFiles, globs)`); all clear → `repo.status = "ready"`.
    - `handoff(repo, info, session, input: HandoffInput): Promise<{ clean: boolean; closed: boolean; issues: Issue[]; session: Session }>` — spec §11.4: (1) check commands, skipped when the worktree holds no claim and `HEAD === session.startCommit`; (2) clean tree; (3) claim held by this worktree is `passing` and not stale, or `blocked`, or `active` with `input.pauseNote` (saved to the feature); (4) stale; (5) `findDebugLines(addedLines(startCommit, HEAD))` with repo patterns or defaults; (6) trace files + `findTraceCommits(commitMessages(startCommit, HEAD))` with repo `traceGuard` overrides or defaults; (7) on close store `summary`, `notes = { completed, nextSteps, knownIssues, testStatus }`, `handoffReport = { issues, runIds }`, `endCommit`. No issues → close `clean`. Issues and `!force` → stay open. Issues and `force` → close `unclean` with `forceReason`.
- [ ] **Step 1: Write failing tests:** readiness fails with a tracked `AGENTS.md` (issue `trace_files`), passes after it is removed and committed, and sets `ready`; readiness fails with two features (`features`); handoff with an uncommitted file → `clean: false`, `closed: false`, issue `clean_tree`; with a committed `console.log(1)` in `a.ts` → `debug`; with a commit whose message has `Co-Authored-By: Claude <noreply@anthropic.com>` → `trace_commits`; `active` claim without `pauseNote` → `claim`, with `pauseNote` → no claim issue and feature `pauseNote` saved; failing check command → `checks`; `force: true, reason: "out of context"` → `closed: true`, session `unclean`; all clear → session `clean`; an orchestrator session (no claim, no commits) skips the check commands (assert no `check` runs recorded).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): readiness gate and clean-handoff checks with trace guard`

---

### Task 11: Context payload and `createHarness`

**Files:** Create `packages/core/src/services/context.ts`, `packages/core/src/harness.ts`; Modify `packages/core/src/index.ts`, `packages/core/src/db/client.ts`; Test `packages/core/src/services/context.spec.ts`

**Interfaces:**
- Produces:
  - `type ContextResult = { managed: false; relinkSuggested: boolean } | ManagedContext`
  - `interface ManagedContext { managed: true; rules?: string /* OPERATING_RULES, only when the session was just opened */; repo: { name: string; description: string | null; status: RepoStatus; hardConstraints: string[]; setupCommand: string | null; checkCommands: CheckCommand[]; mainBranch: string }; session: { id: string; worktreePath: string; branch: string | null; startCommit: string; reused: boolean }; claim: { key: string; behavior: string; verification: string; state: FeatureState; pauseNote: string | null; blockedReason: string | null } | null; queue: Record<FeatureState, number>; done: boolean /* ≥1 feature and none not_started/active/blocked */; activeElsewhere: Array<{ key: string; worktreePath: string; branch: string | null; state: FeatureState }>; nextReady: Array<{ key: string; behavior: string }> /* max 5 */; readyToMerge: Array<{ key: string; branch: string | null; commitSha: string; diffStat: unknown }>; notes: { knownIssues: string[]; nextSteps: string[] }; recentDecisions: Array<{ key: string; date: string; title: string }> /* max 5 */; docs: Array<{ slug: string; kind: DocKind; title: string; trigger: string | null }>; agents: Array<{ key: string; role: string; model: string | null; instructions: string }>; readiness: { ready: boolean; missing: string[] }; warnings: string[] }`
  - `class ContextService` — `getContext(repoRoot): Promise<ContextResult>`: resolve → unmanaged result; else `sessions.sweepDead`, `runs.sweepOrphans`, `features.refreshGitState`, `sessions.openOrReuse`, assemble. Warnings: previous session `unclean`/`abandoned` (with its issue checks), this worktree's claim is orphaned from an abandoned session, any `regressed` or `stale` feature.
  - `interface Harness { prisma: PrismaClient; repos: RepoService; sessions: SessionService; knowledge: KnowledgeService; runs: RunService; features: FeatureService; checks: ChecksService; context: ContextService }`
  - `createHarness(opts: { prisma: PrismaClient; databaseUrl: string; pid?: number; maxParallelRuns?: number; now?: () => Date }): Harness`; `defaultMaxParallelRuns(): number`.
  - `withDbErrors<T>(fn: () => Promise<T>): Promise<T>` in `db/client.ts` — maps connection failures (`ECONNREFUSED`, Prisma `P1001`) to `HarnessError` `DB_UNAVAILABLE` (WHY includes the URL without password; FIX `docker compose up -d harness-postgres`). `ContextService.getContext` calls through it; the MCP layer (Plan 03) also wraps every tool handler in it.
  - `index.ts` exports everything above plus Plan 01 exports and the domain constants.
- [ ] **Step 1: Write failing tests:** unregistered repo → `{ managed: false, relinkSuggested: false }`; first call includes `rules`, second call (same worktree) does not and `session.reused === true`; with F01 active in worktree A, context from worktree B lists F01 in `activeElsewhere` and `claim: null`; `done` false with a not_started feature, true when all are `passing`/`merged`; `readyToMerge` lists a passing feature with its branch; previous `unclean` session → a warning; `createHarness` with `databaseUrl` on port 1 → `getContext` rejects with code `DB_UNAVAILABLE` and FIX containing `docker compose up -d harness-postgres`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.**
- [ ] **Step 4: Run all core tests** `pnpm exec vitest run --project core` → PASS.
- [ ] **Step 5: Commit** `feat(core): get_context payload and createHarness facade`
