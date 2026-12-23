import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPrisma } from "../db/client.js";
import { HarnessError } from "../errors.js";
import type { PrismaClient, Repo, Session } from "../generated/prisma/client.js";
import { inspectWorktree, type WorktreeInfo } from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import { FeatureService } from "./features.js";
import { RepoService } from "./repos.js";
import { RunService } from "./runs.js";
import { SessionService } from "./sessions.js";

let db: TestDb;
let extra: PrismaClient;
const fixtures: GitFixture[] = [];

function deps(prisma: PrismaClient = db.prisma): HarnessDeps {
  return { prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
}
function services(prisma: PrismaClient = db.prisma) {
  const d = deps(prisma);
  const repos = new RepoService(d);
  return { repos, sessions: new SessionService(d), features: new FeatureService(d, new RunService(d, { values: async () => [] }), repos) };
}

interface Env {
  git: GitFixture;
  repo: Repo;
  features: FeatureService;
  /** Opens a session for a worktree (creating the worktree + branch when `branch` is given). */
  wt(branch: string, dirName: string): Promise<{ info: WorktreeInfo; session: Session }>;
  main(): Promise<{ info: WorktreeInfo; session: Session }>;
}

async function setup(opts: { defaultBranch?: string; ready?: boolean } = {}): Promise<Env> {
  const git = await createGitRepo({ defaultBranch: opts.defaultBranch });
  fixtures.push(git);
  const s = services();
  let repo = await s.repos.init(git.dir, { name: "r" } as never);
  if (opts.ready ?? true) repo = await db.prisma.repo.update({ where: { id: repo.id }, data: { status: "ready" } });
  const open = async (info: WorktreeInfo) => ({ info, session: (await s.sessions.openOrReuse(repo, info)).session });
  return {
    git,
    repo,
    features: s.features,
    main: async () => open(await inspectWorktree(git.dir)),
    wt: async (branch, dirName) => open(await inspectWorktree(await git.worktree(branch, dirName))),
  };
}

const V = "node -e \"process.exit(0)\" && node -e \"1\"";
async function feat(env: Env, s: Session, key: string, extraInput: Record<string, unknown> = {}) {
  return env.features.upsert(env.repo, s, { key, behavior: `b ${key}`, verification: V, state: "not_started", ...extraInput } as never);
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HarnessError) return e.code;
    throw e;
  }
  return "OK";
}
async function err(p: Promise<unknown>): Promise<HarnessError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HarnessError) return e;
    throw e;
  }
  throw new Error("expected a HarnessError");
}
async function eventNames(sessionId: string): Promise<string[]> {
  const rows = await db.prisma.sessionEvent.findMany({ where: { sessionId, kind: "state_change" }, orderBy: { at: "asc" } });
  return rows.map((r) => r.name);
}

beforeAll(async () => {
  db = await createTestDb();
  extra = getPrisma(db.url);
}, 120_000);
afterAll(async () => {
  await extra.$disconnect();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

describe("FeatureService upsert", () => {
  it("rejects a missing dependency, a cycle and trivial verification", async () => {
    const env = await setup();
    const { session } = await env.main();
    expect(await code(feat(env, session, "F01", { dependsOn: ["F99"] }))).toBe("NOT_FOUND");
    await feat(env, session, "F01");
    await feat(env, session, "F02", { dependsOn: ["F01"] });
    expect(await code(feat(env, session, "F01", { dependsOn: ["F02"] }))).toBe("VALIDATION");
    expect(await code(feat(env, session, "F03", { verification: "true" }))).toBe("TRIVIAL_VERIFICATION");
  });

  it("applies defaults on create and keeps omitted optionals on edit", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await feat(env, session, "F01");
    expect(a.dependsOn).toEqual([]);
    expect(a.exclusive).toBe(false);
    await feat(env, session, "F02", { dependsOn: ["F01"], exclusive: true, timeoutSec: 30 });
    const edited = await feat(env, session, "F02", { behavior: "new" });
    expect(edited.dependsOn).toEqual(["F01"]);
    expect(edited.exclusive).toBe(true);
    expect(edited.timeoutSec).toBe(30);
    expect(edited.behavior).toBe("new");
  });

  it("stores a description, keeps it when an edit omits it and clears it when blank", async () => {
    const env = await setup();
    const { session } = await env.main();
    expect((await feat(env, session, "F01")).description).toBeNull();
    const md = "**Files:** `a.ts`\n\n- [ ] Step 1";
    expect((await feat(env, session, "F02", { description: md })).description).toBe(md);
    expect((await feat(env, session, "F02", { behavior: "new" })).description).toBe(md);
    expect((await feat(env, session, "F02", { description: "# v2" })).description).toBe("# v2");
    expect((await feat(env, session, "F02", { description: " \n" })).description).toBeNull();
  });

  it("locks the verification of an active feature", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await env.features.claim(env.repo, w.info, w.session, "F01");
    expect(await code(feat(env, session, "F01", { verification: `${V} && node -e "2"` }))).toBe("VERIFICATION_LOCKED");
  });

  it("sets verificationEditedAt only when the verification is edited after creation", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await feat(env, session, "F01");
    expect(a.verificationEditedAt).toBeNull();
    const same = await feat(env, session, "F01", { behavior: "reworded" });
    expect(same.verificationEditedAt).toBeNull();
    const b = await feat(env, session, "F01", { verification: `${V} && node -e "2"` });
    expect(b.verificationEditedAt).not.toBeNull();
    expect(b.state).toBe("not_started");
    expect(await eventNames(session.id)).toEqual(["F01: ∅→not_started", "F01: not_started→not_started"]);
  });
});

describe("FeatureService claim rules", () => {
  it("refuses claims before the repo is ready", async () => {
    const env = await setup({ ready: false });
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    const e = await err(env.features.claim(env.repo, w.info, w.session));
    expect(e.code).toBe("NOT_READY");
    expect(e.fix).toContain("harness_check_readiness");
    expect(e.fix).toContain("harness_update_config");
    expect(e.fix).toContain("harness_upsert_feature");
    expect(e.fix).not.toContain("harness_init");
  });

  it("refuses to claim on main and on master", async () => {
    const env = await setup();
    const m = await env.main();
    await feat(env, m.session, "F01");
    expect(await code(env.features.claim(env.repo, m.info, m.session))).toBe("ON_MAIN_BRANCH");
    const e2 = await setup({ defaultBranch: "master" });
    const m2 = await e2.main();
    await feat(e2, m2.session, "F01");
    expect(await code(e2.features.claim(e2.repo, m2.info, m2.session, "F01"))).toBe("ON_MAIN_BRANCH");
  });

  it("refuses a detached HEAD", async () => {
    const env = await setup();
    const { session } = await env.main();
    const dir = await env.git.worktree("feat/d", "wd");
    await env.git.git(["checkout", "--detach"], dir);
    const info = await inspectWorktree(dir);
    expect(info.branch).toBeNull();
    await feat(env, session, "F01");
    expect(await code(env.features.claim(env.repo, info, session))).toBe("DETACHED_HEAD");
  });

  it("enforces WIP=1 per worktree", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await feat(env, session, "F02");
    const got = await env.features.claim(env.repo, w.info, w.session);
    expect(got.key).toBe("F01");
    expect(got.state).toBe("active");
    expect(await code(env.features.claim(env.repo, w.info, w.session))).toBe("WIP_LIMIT");
    expect(await code(env.features.claim(env.repo, w.info, w.session, "F02"))).toBe("WIP_LIMIT");
  });

  it("gates on dependencies and excludes them from the ready list", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await feat(env, session, "F02", { dependsOn: ["F01"] });
    expect(await code(env.features.claim(env.repo, w.info, w.session, "F02"))).toBe("DEPENDENCIES_NOT_MERGED");
    const ready = await env.features.list(env.repo.id, { ready: true });
    expect(ready.map((f) => f.key)).toEqual(["F01"]);
    const all = await env.features.list(env.repo.id);
    expect(all.map((f) => [f.key, f.ready])).toEqual([["F01", true], ["F02", false]]);
    expect(all[0]!.lastRun).toBeNull();
  });

  it("reports TASK_TAKEN for an active task and TASK_NOT_CLAIMABLE for others", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await env.wt("feat/a", "wa");
    const b = await env.wt("feat/b", "wb");
    await feat(env, session, "F01");
    await env.features.claim(env.repo, a.info, a.session, "F01");
    expect(await code(env.features.claim(env.repo, b.info, b.session, "F01"))).toBe("TASK_TAKEN");
    expect(await code(env.features.claim(env.repo, b.info, b.session))).toBe("TASK_NOT_CLAIMABLE");
    expect(await code(env.features.claim(env.repo, b.info, b.session, "F77"))).toBe("NOT_FOUND");
  });

  it("refuses a branch whose task is passing but unmerged", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await feat(env, session, "F02");
    await env.features.claim(env.repo, w.info, w.session, "F01");
    await db.prisma.feature.update({ where: { repoId_key: { repoId: env.repo.id, key: "F01" }, }, data: { state: "passing" } });
    const e = await err(env.features.claim(env.repo, w.info, w.session));
    expect(e.code).toBe("BRANCH_HAS_UNMERGED_TASK");
    expect(e.fix).toContain("git switch -c feat/<key>-<slug> main");
  });

  it("names the main branch as the base in every new-branch FIX", async () => {
    const env = await setup({ defaultBranch: "master" });
    const m = await env.main();
    await feat(env, m.session, "F01");
    expect((await err(env.features.claim(env.repo, m.info, m.session))).fix).toContain("git switch -c feat/<key>-<slug> master");
    const dir = await env.git.worktree("feat/d", "wd");
    await env.git.git(["checkout", "--detach"], dir);
    const detached = await inspectWorktree(dir);
    expect((await err(env.features.claim(env.repo, detached, m.session, "F01"))).fix).toContain("git switch -c feat/F01-<slug> master");
  });
});

describe("FeatureService atomic claims", () => {
  it("hands three ready tasks to five concurrent workers over two clients", async () => {
    const env = await setup();
    const { session } = await env.main();
    for (const k of ["F01", "F02", "F03"]) await feat(env, session, k);
    const other = services(extra).features;
    const workers = await Promise.all([1, 2, 3, 4, 5].map((i) => env.wt(`feat/w${i}`, `w${i}`)));
    const results = await Promise.allSettled(
      workers.map((w, i) => (i % 2 === 0 ? env.features : other).claim(env.repo, w.info, w.session)),
    );
    const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<FeatureService["claim"]>>> => r.status === "fulfilled");
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(3);
    expect(new Set(ok.map((r) => r.value.key)).size).toBe(3);
    expect(bad).toHaveLength(2);
    for (const r of bad) expect((r.reason as HarnessError).code).toBe("TASK_NOT_CLAIMABLE");
  });
});

describe("FeatureService release / reopen / merged", () => {
  it("releases to blocked keeping the claim, then back to not_started clearing it", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await env.wt("feat/a", "wa");
    const b = await env.wt("feat/b", "wb");
    await feat(env, session, "F01");
    await env.features.claim(env.repo, a.info, a.session, "F01");
    expect(await code(env.features.release(env.repo, b.info, b.session, "F01", "blocked", "x"))).toBe("INVALID_STATE");
    const blocked = await env.features.release(env.repo, a.info, a.session, "F01", "blocked", "needs api");
    expect(blocked.state).toBe("blocked");
    expect(blocked.claimWorktree).toBe(a.info.worktreePath);
    expect(blocked.blockedReason).toBe("needs api");
    const wip = await err(env.features.claim(env.repo, a.info, a.session));
    expect(wip.code).toBe("WIP_LIMIT");
    expect(wip.fix).toBe(
      "this worktree holds blocked task F01; open a new worktree (and branch from main) for the next task, " +
        "or release F01 to not_started once the blocker is resolved",
    );
    const freed = await env.features.release(env.repo, a.info, a.session, "F01", "not_started", "done waiting");
    expect(freed.state).toBe("not_started");
    expect(freed.claimWorktree).toBeNull();
    expect(freed.claimBranch).toBeNull();
    expect(freed.blockedReason).toBeNull();
  });

  it("reopens from merged clearing results, and requires a reason", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await env.features.claim(env.repo, a.info, a.session, "F01");
    expect(await code(env.features.markMerged(env.repo, session, "F01"))).toBe("INVALID_STATE");
    const run = await db.prisma.verificationRun.create({
      data: {
        repoId: env.repo.id,
        kind: "feature",
        status: "passed",
        command: V,
        cwd: a.info.worktreePath,
        branch: "feat/a",
        commitSha: "abc",
        dirty: false,
        featureId: (await db.prisma.feature.findFirstOrThrow({ where: { repoId: env.repo.id, key: "F01" } })).id,
      },
    });
    await db.prisma.feature.updateMany({
      where: { repoId: env.repo.id, key: "F01" },
      data: { state: "passing", passedRunId: run.id, stale: true, regressed: true },
    });
    const listed = await env.features.list(env.repo.id);
    expect(listed[0]!.lastRun).toMatchObject({ id: run.id, status: "passed", commitSha: "abc" });
    const merged = await env.features.markMerged(env.repo, session, "F01");
    expect(merged.state).toBe("merged");
    expect(merged.mergedAt).not.toBeNull();
    expect(merged.claimWorktree).toBeNull();
    expect(merged.stale).toBe(false);
    expect(merged.regressed).toBe(false);
    const rel = await err(env.features.release(env.repo, a.info, a.session, "F01", "not_started", "x"));
    expect(rel.code).toBe("INVALID_STATE");
    expect(rel.fix).toContain("harness_reopen_feature");
    expect(await code(env.features.reopen(env.repo, session, "F01", "  "))).toBe("VALIDATION");
    const re = await env.features.reopen(env.repo, session, "F01", "regressed in prod");
    expect(re.state).toBe("not_started");
    expect(re.passedRunId).toBeNull();
    expect(re.mergedAt).toBeNull();
    expect(re.stale).toBe(false);
    expect(re.regressed).toBe(false);
    expect(await code(env.features.reopen(env.repo, session, "F01", "again"))).toBe("INVALID_STATE");
  });

  it("records a state_change event for each transition", async () => {
    const env = await setup();
    const { session } = await env.main();
    const a = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    await env.features.claim(env.repo, a.info, a.session, "F01");
    await env.features.release(env.repo, a.info, a.session, "F01", "blocked", "r");
    await env.features.release(env.repo, a.info, a.session, "F01", "not_started", "r");
    await db.prisma.feature.updateMany({ where: { repoId: env.repo.id, key: "F01" }, data: { state: "passing" } });
    await env.features.markMerged(env.repo, session, "F01");
    await env.features.reopen(env.repo, session, "F01", "why");
    expect(await eventNames(a.session.id)).toEqual(["F01: not_started→active", "F01: active→blocked", "F01: blocked→not_started"]);
    expect(await eventNames(session.id)).toEqual(["F01: ∅→not_started", "F01: passing→merged", "F01: merged→not_started"]);
  });
});

describe("FeatureService guarded edits and index-level WIP", () => {
  it("does not let an edit with a stale snapshot override the lock of a freshly claimed task (R3)", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    const stale = await feat(env, session, "F01");
    await env.features.claim(env.repo, w.info, w.session, "F01");
    const input = { key: "F01", behavior: "b", verification: `${V} && node -e "9"`, state: "not_started" };
    const applyEdit = (env.features as unknown as {
      applyEdit(f: typeof stale, i: unknown, s: Session, attempt: number): Promise<unknown>;
    }).applyEdit.bind(env.features);
    expect(await code(applyEdit(stale, input, session, 1))).toBe("VERIFICATION_LOCKED");
    const row = await db.prisma.feature.findFirstOrThrow({ where: { repoId: env.repo.id, key: "F01" } });
    expect(row.verification).toBe(V);
  });

  it("maps a Feature_claim_wip_key violation from the conditional claim to WIP_LIMIT", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01");
    const second = await feat(env, session, "F02");
    await env.features.claim(env.repo, w.info, w.session, "F01");
    // Bypass claim()'s pre-check so the partial unique index itself rejects the write.
    const tryClaim = (env.features as unknown as {
      tryClaim(f: typeof second, i: WorktreeInfo, b: string, at: Date): Promise<unknown>;
    }).tryClaim.bind(env.features);
    expect(await code(tryClaim(second, w.info, "feat/a", new Date()))).toBe("WIP_LIMIT");
    const row = await db.prisma.feature.findFirstOrThrow({ where: { repoId: env.repo.id, key: "F02" } });
    expect(row.state).toBe("not_started");
  });

  it("releases a feature created as blocked (no claim) from any worktree", async () => {
    const env = await setup();
    const { session } = await env.main();
    const w = await env.wt("feat/a", "wa");
    await feat(env, session, "F01", { state: "blocked", blockedReason: "waiting for API key" });
    const upd = await env.features.release(env.repo, w.info, w.session, "F01", "blocked", "still waiting");
    expect(upd.blockedReason).toBe("still waiting");
    const freed = await env.features.release(env.repo, w.info, w.session, "F01", "not_started", "key arrived");
    expect(freed.state).toBe("not_started");
    expect(freed.blockedReason).toBeNull();
    expect(await eventNames(w.session.id)).toContain("F01: blocked→not_started");
  });
});
