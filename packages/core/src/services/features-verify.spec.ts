import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import type { Prisma, Repo, Session, VerificationRun } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { Checkout } from "../machine/index.js";
import { checkoutOf, createGitRepo, createTestDb, testMachine, type GitFixture, type TestDb } from "../testing/index.js";
import { FeatureService } from "./features.js";
import { RepoService } from "./repos.js";
import { RunService } from "./runs.js";
import { SessionService } from "./sessions.js";

let db: TestDb;
const fixtures: GitFixture[] = [];

const VERIFY = `node -e "require('fs').accessSync('done.txt')"`;

interface Env {
  git: GitFixture;
  repo: Repo;
  features: FeatureService;
  main: { info: Checkout; session: Session };
  wt(branch: string, dirName: string): Promise<{ dir: string; info: Checkout; session: Session }>;
}

async function setup(): Promise<Env> {
  const git = await createGitRepo();
  fixtures.push(git);
  const d: HarnessDeps = { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
  const repos = new RepoService(d);
  const sessions = new SessionService(d);
  const features = new FeatureService(d, new RunService(d, { values: async () => [] }), repos);
  let repo = await repos.init(testMachine, git.dir, { name: "r" } as never);
  repo = await db.prisma.repo.update({ where: { id: repo.id }, data: { status: "ready" } });
  const open = async (info: Checkout) => ({ info, session: (await sessions.openOrReuse(repo, info)).session });
  const main = await open(await checkoutOf(git.dir));
  return {
    git,
    repo,
    features,
    main,
    wt: async (branch, dirName) => {
      const dir = await git.worktree(branch, dirName);
      return { dir, ...(await open(await checkoutOf(dir))) };
    },
  };
}

async function claimed(env: Env, key: string, branch: string, dirName: string) {
  await env.features.upsert(env.repo, env.main.session, { key, behavior: `b ${key}`, verification: VERIFY, state: "not_started" } as never);
  const w = await env.wt(branch, dirName);
  await env.features.claim(env.repo, w.info, w.session, key);
  return w;
}

async function commitIn(env: Env, dir: string, files: Record<string, string>, msg: string): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  await env.git.git(["add", "-A"], dir);
  await env.git.git(["commit", "-m", msg], dir);
  return env.git.git(["rev-parse", "HEAD"], dir);
}

async function get(env: Env, key: string) {
  return db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: env.repo.id, key } } });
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

/** Gets F01 to `passing` on `feat/a`. */
async function passing(env: Env) {
  const w = await claimed(env, "F01", "feat/a", "wa");
  await commitIn(env, w.dir, { "done.txt": "x" }, "add done");
  const res = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
  expect(res.feature.state).toBe("passing");
  return { w, res };
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

describe("FeatureService.verify", () => {
  it("stays active on failure, then passes after the file is committed", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const failed = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(failed.run.status).toBe("failed");
    expect(failed.feature.state).toBe("active");

    await commitIn(env, w.dir, { "done.txt": "x" }, "add done");
    const ok = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(ok.run.status).toBe("passed");
    expect(ok.feature.state).toBe("passing");
    expect(ok.feature.passedRunId).toBe(ok.run.id);
    expect(ok.feature.claimWorktree).toBe(w.info.worktreePath);
    const row = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: ok.run.id } });
    expect((row.diffStat as { files: number }).files).toBeGreaterThanOrEqual(1);
    expect(row.mergeBase).toMatch(/^[0-9a-f]{40}$/);
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: w.session.id, kind: "state_change" } });
    expect(events.map((e) => e.name)).toContain("F01: active→passing");
  }, 60_000);

  it("does not count a pass on a dirty tree", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    writeFileSync(path.join(w.dir, "done.txt"), "x");
    const res = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(res.run.status).toBe("passed");
    expect(res.run.dirty).toBe(true);
    expect(res.feature.state).toBe("active");
    expect(res.feature.passedRunId).toBeNull();
  }, 60_000);

  it("refuses to verify from another worktree or an unclaimed task", async () => {
    const env = await setup();
    await claimed(env, "F01", "feat/a", "wa");
    const other = await env.wt("feat/b", "wb");
    expect(await code(env.features.verify(env.repo, other.info, other.session, "F01", 5))).toBe("INVALID_STATE");
    await env.features.upsert(env.repo, env.main.session, { key: "F02", behavior: "b", verification: VERIFY, state: "not_started" } as never);
    expect(await code(env.features.verify(env.repo, other.info, other.session, "F02", 5))).toBe("INVALID_STATE");
    expect(await code(env.features.verify(env.repo, other.info, other.session, "F99", 5))).toBe("NOT_FOUND");
  }, 60_000);

  it("names the real state when this worktree holds a blocked task, or the task is merged", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await env.features.release(env.repo, w.info, w.session, "F01", "blocked", "needs api key");
    const b = await err(env.features.verify(env.repo, w.info, w.session, "F01", 5));
    expect(b.code).toBe("INVALID_STATE");
    expect(b.error).toContain("blocked");
    expect(b.error).toContain("needs api key");
    expect(b.fix).toContain("harness_release_task");
    expect(b.fix).toContain("new worktree");
    expect(b.fix).toContain("main");
    expect(b.fix).not.toContain("Claim the task first");

    await db.prisma.feature.updateMany({
      where: { repoId: env.repo.id, key: "F01" },
      data: { state: "merged", claimWorktree: null, claimBranch: null, claimedAt: null },
    });
    const m = await err(env.features.verify(env.repo, w.info, w.session, "F01", 5));
    expect(m.error).toContain("merged");
    expect(m.error).toContain("nothing to verify");
    expect(m.fix).not.toContain("Claim the task first");
  }, 60_000);

  it("flags a regression when a passing task is re-verified and fails, and clears it on a pass", async () => {
    const env = await setup();
    const { w } = await passing(env);
    await env.git.git(["rm", "done.txt"], w.dir);
    await env.git.git(["commit", "-m", "remove done"], w.dir);
    const bad = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(bad.run.status).toBe("failed");
    expect(bad.feature.state).toBe("passing");
    expect(bad.feature.regressed).toBe(true);

    await commitIn(env, w.dir, { "done.txt": "y" }, "restore");
    const good = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(good.feature.regressed).toBe(false);
    expect(good.feature.passedRunId).toBe(good.run.id);
  }, 120_000);
});

const COMMITS = "git commit --allow-empty -m x";
const NOT_COUNTED = "The code changed while the verification ran, so the result was not counted. Verify again.";

async function setVerification(env: Env, verification: string) {
  await db.prisma.feature.updateMany({ where: { repoId: env.repo.id, key: "F01" }, data: { verification } });
}

async function until(done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("condition not met in time");
}

describe("a verification whose code changed does not count", () => {
  it("leaves an active task active when the command itself commits, and warns", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await setVerification(env, COMMITS);
    const res = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(res.run).toMatchObject({ status: "passed", exitCode: 0, headMoved: true, commitSha: w.info.headSha });
    expect(res.warnings).toEqual([NOT_COUNTED]);
    expect(res.feature.state).toBe("active");
    expect(res.feature.passedRunId).toBeNull();
  }, 60_000);

  it("leaves a passing task's pass and regressed flag alone, whether the command passed or failed", async () => {
    const env = await setup();
    const { w, res } = await passing(env);
    for (const [command, status] of [[COMMITS, "passed"], [`${COMMITS} && node -e "process.exit(1)"`, "failed"]] as const) {
      await setVerification(env, command);
      const again = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
      expect(again.run).toMatchObject({ status, headMoved: true });
      expect(again.warnings).toEqual([NOT_COUNTED]);
      expect(again.feature).toMatchObject({ state: "passing", passedRunId: res.run.id, regressed: false });
    }
  }, 60_000);

  it("still promotes when the command only leaves an untracked file behind", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await setVerification(env, `node -e "require('fs').writeFileSync('report.txt', 'x')"`);
    const res = await env.features.verify(env.repo, w.info, w.session, "F01", 60);
    expect(res.run).toMatchObject({ status: "passed", headMoved: false });
    expect(res.warnings).toEqual([]);
    expect(res.feature.state).toBe("passing");
  }, 60_000);

  it("does not count a run when a commit was made while it was queued", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await commitIn(env, w.dir, { "done.txt": "x" }, "add done");
    const d: HarnessDeps = { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
    const runs = new RunService(d, { values: async () => [] });
    const blocker = await runs.start({
      repo: env.repo, sessionId: null, machine: testMachine, worktreePath: env.main.info.worktreePath, kind: "check", timeoutSec: 60, exclusive: true,
      command: `node -e "setInterval(() => { if (require('fs').existsSync('go.txt')) process.exit(0) }, 50)"`,
    });
    await until(async () => (await runs.get(blocker)).status === "running");

    const verifying = env.features.verify(env.repo, w.info, w.session, "F01", 60);
    const f = await get(env, "F01");
    await until(async () => (await db.prisma.verificationRun.count({ where: { featureId: f.id, status: "queued" } })) === 1);
    await commitIn(env, w.dir, { "more.txt": "m" }, "more");
    writeFileSync(path.join(env.git.dir, "go.txt"), "x");

    const res = await verifying;
    expect(res.run).toMatchObject({ status: "passed", headMoved: true });
    expect(res.warnings).toEqual([NOT_COUNTED]);
    expect(res.feature.state).toBe("active");
  }, 60_000);
});

describe("claims never stack on an unmerged pass", () => {
  it("refuses a branch that carries a passing task's commit, and accepts one branched from main", async () => {
    const env = await setup();
    const { w } = await passing(env);
    await env.features.upsert(env.repo, env.main.session, { key: "F02", behavior: "b", verification: VERIFY, state: "not_started" } as never);
    await env.git.git(["switch", "-c", "feat/b"], w.dir);
    const onB = await checkoutOf(w.dir);
    const e = await err(env.features.claim(env.repo, onB, w.session, "F02"));
    expect(e.code).toBe("BRANCH_HAS_UNMERGED_TASK");
    expect(e.error).toContain("F01");
    expect(e.fix).toContain("git switch -c feat/<key>-<slug> main");

    await env.git.git(["switch", "-c", "feat/c", "main"], w.dir);
    const onC = await checkoutOf(w.dir);
    const got = await env.features.claim(env.repo, onC, w.session, "F02");
    expect(got.state).toBe("active");
    expect(got.claimBranch).toBe("feat/c");
  }, 60_000);
});

describe("FeatureService.refreshGitState", () => {
  it("marks a task merged once its passed commit is reachable from main", async () => {
    const env = await setup();
    const { w } = await passing(env);
    await env.git.git(["merge", "--no-ff", "-m", "merge feat/a", "feat/a"]);
    await env.features.refreshGitState(env.repo, env.main.info, env.main.session.id);
    const f = await get(env, "F01");
    expect(f.state).toBe("merged");
    expect(f.mergedAt).not.toBeNull();
    expect(f.claimWorktree).toBeNull();
    expect(f.claimBranch).toBeNull();
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: env.main.session.id, kind: "state_change" } });
    expect(events.map((e) => e.name)).toContain("F01: passing→merged");
    expect(w.dir).toBeTruthy();
  }, 60_000);

  it("marks a pass stale when the branch moves, and clears it when HEAD returns", async () => {
    const env = await setup();
    const { w } = await passing(env);
    const passed = await env.git.git(["rev-parse", "HEAD"], w.dir);
    await commitIn(env, w.dir, { "more.txt": "m" }, "more");
    await env.features.refreshGitState(env.repo, env.main.info);
    expect((await get(env, "F01")).stale).toBe(true);
    expect((await get(env, "F01")).state).toBe("passing");
    await env.git.git(["reset", "--hard", passed], w.dir);
    await env.features.refreshGitState(env.repo, env.main.info);
    expect((await get(env, "F01")).stale).toBe(false);
  }, 60_000);

  it("releases the claim of an active task whose worktree vanished", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await env.git.git(["worktree", "remove", "--force", w.dir]);
    await env.features.refreshGitState(env.repo, env.main.info, env.main.session.id);
    const f = await get(env, "F01");
    expect(f.state).toBe("not_started");
    expect(f.claimWorktree).toBeNull();
    expect(f.claimBranch).toBeNull();
    expect(f.claimedAt).toBeNull();
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: env.main.session.id, kind: "state_change" } });
    expect(events.map((e) => e.name)).toContain("F01: active→not_started");
  }, 60_000);

  it("keeps a blocked task blocked when its worktree vanishes, clearing only the claim", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    await env.features.release(env.repo, w.info, w.session, "F01", "blocked", "needs api key");
    await db.prisma.feature.updateMany({ where: { repoId: env.repo.id, key: "F01" }, data: { pauseNote: "half done" } });
    await env.git.git(["worktree", "remove", "--force", w.dir]);
    await env.features.refreshGitState(env.repo, env.main.info, env.main.session.id);
    const f = await get(env, "F01");
    expect(f.state).toBe("blocked");
    expect(f.claimWorktree).toBeNull();
    expect(f.claimBranch).toBeNull();
    expect(f.claimedAt).toBeNull();
    expect(f.blockedReason).toBe("needs api key");
    expect(f.pauseNote).toBe("half done");
    expect((await env.features.list(env.repo.id, { ready: true })).map((x) => x.key)).toEqual([]);
    const other = await env.wt("feat/b", "wb");
    const freed = await env.features.release(env.repo, other.info, other.session, "F01", "not_started", "key arrived");
    expect(freed.state).toBe("not_started");
  }, 60_000);

  it("does not clear a claim made after its snapshot when the old worktree vanished", async () => {
    const env = await setup();
    const a = await claimed(env, "F01", "feat/a", "wa");
    const b = await env.wt("feat/b", "wb");
    await env.git.git(["worktree", "remove", "--force", a.dir]);
    const f = await get(env, "F01");
    // Between the refresh's read and its write, the task is released and claimed again by worktree b.
    const svc = hookedFeatures(() =>
      db.prisma.feature.update({
        where: { id: f.id },
        data: { claimWorktree: b.info.worktreePath, claimBranch: "feat/b", claimedAt: new Date(Date.now() + 1000) },
      }),
    );
    await svc.refreshGitState(env.repo, env.main.info);
    const after = await get(env, "F01");
    expect(after.state).toBe("active");
    expect(after.claimWorktree).toBe(b.info.worktreePath);
  }, 60_000);

  it("does not mark merged, or flip stale on, a task that passed again after its snapshot", async () => {
    const env = await setup();
    const { w } = await passing(env);
    await env.git.git(["merge", "--no-ff", "-m", "merge feat/a", "feat/a"]);
    const f = await get(env, "F01");
    const newer = await mkRun(env, f.id, { cwd: w.info.worktreePath, commitSha: "b".repeat(40) });
    const svc = hookedFeatures(() => db.prisma.feature.update({ where: { id: f.id }, data: { passedRunId: newer.id } }));
    await svc.refreshGitState(env.repo, env.main.info);
    expect((await get(env, "F01")).state).toBe("passing");

    // Stale: the snapshot's pass is at the old HEAD; a newer pass at the new HEAD lands meanwhile.
    const env2 = await setup();
    const p2 = await passing(env2);
    await commitIn(env2, p2.w.dir, { "more.txt": "m" }, "more");
    const f2 = await get(env2, "F01");
    const atHead = await mkRun(env2, f2.id, { cwd: p2.w.info.worktreePath, commitSha: await env2.git.git(["rev-parse", "HEAD"], p2.w.dir) });
    const svc2 = hookedFeatures(() => db.prisma.feature.update({ where: { id: f2.id }, data: { passedRunId: atHead.id } }));
    await svc2.refreshGitState(env2.repo, env2.main.info);
    expect((await get(env2, "F01")).stale).toBe(false);
  }, 120_000);

  it("skips a feature whose branch was deleted without aborting the refresh", async () => {
    const env = await setup();
    const { w } = await passing(env);
    await env.features.upsert(env.repo, env.main.session, { key: "F02", behavior: "b", verification: VERIFY, state: "not_started" } as never);
    const w2 = await env.wt("feat/c", "wc");
    await env.features.claim(env.repo, w2.info, w2.session, "F02");
    rmSync(w2.dir, { recursive: true, force: true });
    await env.git.git(["worktree", "prune"]);
    await env.git.git(["branch", "-D", "feat/c"]);
    await env.features.refreshGitState(env.repo, env.main.info);
    expect((await get(env, "F02")).state).toBe("not_started");
    expect((await get(env, "F01")).state).toBe("passing");
    expect(w.dir).toBeTruthy();
  }, 60_000);
});

/**
 * A FeatureService whose first `feature.findMany` runs `afterRead` before returning, so the caller
 * acts on a snapshot that another process has already changed.
 */
function hookedFeatures(afterRead: () => Promise<unknown>): FeatureService {
  let fired = false;
  const real = db.prisma;
  const featureDelegate = new Proxy(real.feature, {
    get(target, prop) {
      if (prop === "findMany") {
        return async (...args: Parameters<typeof target.findMany>) => {
          const rows = await target.findMany(...args);
          if (!fired) {
            fired = true;
            await afterRead();
          }
          return rows;
        };
      }
      const v = Reflect.get(target, prop) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const prisma = new Proxy(real, {
    get(target, prop) {
      if (prop === "feature") return featureDelegate;
      const v = Reflect.get(target, prop) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const d: HarnessDeps = { prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
  return new FeatureService(d, new RunService(d, { values: async () => [] }), new RepoService(d));
}

async function mkRun(env: Env, featureId: string, over: Partial<Prisma.VerificationRunUncheckedCreateInput>): Promise<VerificationRun> {
  return db.prisma.verificationRun.create({
    data: {
      repoId: env.repo.id,
      kind: "feature",
      status: "passed",
      command: VERIFY,
      cwd: "",
      branch: "feat/a",
      commitSha: "a".repeat(40),
      dirty: false,
      featureId,
      ...over,
    },
  });
}

describe("verify results are tied to the claim, branch and order", () => {
  it("refuses to re-check a passing task after the worktree switched branches", async () => {
    const env = await setup();
    const { w, res } = await passing(env);
    await env.git.git(["switch", "-c", "feat/other"], w.dir);
    const now = await checkoutOf(w.dir);
    expect(now.branch).toBe("feat/other");
    expect(await code(env.features.verify(env.repo, now, w.session, "F01", 5))).toBe("INVALID_STATE");
    const f = await get(env, "F01");
    expect(f.passedRunId).toBe(res.run.id);
    expect(f.regressed).toBe(false);
  }, 60_000);

  it("ignores results from another branch on every path", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const f = await get(env, "F01");
    const other = await mkRun(env, f.id, { cwd: w.info.worktreePath, branch: "feat/other", queuedAt: new Date(Date.now() + 1000) });
    await env.features.applyVerifyResult(f.id, other, testMachine);
    expect((await get(env, "F01")).state).toBe("active");
  }, 60_000);

  it("does not promote a run queued before the claim", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const f = await get(env, "F01");
    const old = await mkRun(env, f.id, { cwd: w.info.worktreePath, queuedAt: new Date(f.claimedAt!.getTime() - 5000) });
    await env.features.applyVerifyResult(f.id, old, testMachine);
    expect((await get(env, "F01")).state).toBe("active");
  }, 60_000);

  it("does not promote a run from a different cwd", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const f = await get(env, "F01");
    const run = await mkRun(env, f.id, { cwd: w.info.worktreePath + "-elsewhere", queuedAt: new Date(Date.now() + 1000) });
    await env.features.applyVerifyResult(f.id, run, testMachine);
    expect((await get(env, "F01")).state).toBe("active");
  }, 60_000);

  it("does not promote a run of a different command", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const f = await get(env, "F01");
    const run = await mkRun(env, f.id, { cwd: w.info.worktreePath, command: "node -e \"1\"", queuedAt: new Date(Date.now() + 1000) });
    await env.features.applyVerifyResult(f.id, run, testMachine);
    expect((await get(env, "F01")).state).toBe("active");
  }, 60_000);

  it("promotes a matching run (control)", async () => {
    const env = await setup();
    const w = await claimed(env, "F01", "feat/a", "wa");
    const f = await get(env, "F01");
    const run = await mkRun(env, f.id, { cwd: w.info.worktreePath, queuedAt: new Date(Date.now() + 1000) });
    await env.features.applyVerifyResult(f.id, run, testMachine);
    expect((await get(env, "F01")).state).toBe("passing");
  }, 60_000);

  it("ignores an older failed run on a passing task", async () => {
    const env = await setup();
    const { w, res } = await passing(env);
    const f = await get(env, "F01");
    const older = await mkRun(env, f.id, {
      status: "failed",
      cwd: w.info.worktreePath,
      queuedAt: new Date(Date.now() - 60_000),
    });
    await env.features.applyVerifyResult(f.id, older, testMachine);
    const after = await get(env, "F01");
    expect(after.regressed).toBe(false);
    expect(after.passedRunId).toBe(res.run.id);
  }, 60_000);
});
