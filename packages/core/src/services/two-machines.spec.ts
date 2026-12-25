import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import type { Feature, Repo, Session } from "../generated/prisma/client.js";
import { createHarness, type Harness } from "../harness.js";
import { localOps, type Checkout, type Machine, type MachineOps } from "../machine/index.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import type { ManagedContext } from "./context.js";

let db: TestDb;
let h: Harness;
const fixtures: GitFixture[] = [];
const VERIFY = `node -e "process.exit(0)"`;

function machine(id: string, opts: { max?: number; ops?: MachineOps } = {}): Machine {
  return { id, name: `machine-${id}`, maxParallelRuns: opts.max ?? 4, closed: new AbortController().signal, ops: opts.ops ?? localOps() };
}
const a = machine("a");
const b = machine("b");

beforeAll(async () => {
  db = await createTestDb();
  h = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  await db.prisma.machine.createMany({ data: [a, b].map(({ id, name }) => ({ id, name })) });
}, 120_000);
afterAll(async () => {
  await h.shutdown();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

async function fixture(hosted = true): Promise<GitFixture> {
  const git = await createGitRepo();
  fixtures.push(git);
  if (hosted) await git.git(["remote", "add", "origin", `https://gitlab.example.invalid/team/${randomUUID()}.git`]);
  return git;
}

/** A ready hosted repo with tasks F01 and F02, registered from machine a. */
async function setup() {
  const git = await fixture();
  const { id } = await h.repos.init(a, git.dir, { name: "r" });
  const repo = await db.prisma.repo.update({ where: { id }, data: { status: "ready" } });
  for (const key of ["F01", "F02"]) {
    await db.prisma.feature.create({ data: { repoId: id, key, behavior: key, verification: VERIFY } });
  }
  return { git, repo };
}
async function open(m: Machine, dir: string): Promise<{ repo: Repo; info: Checkout; session: Session }> {
  const { repo, info } = await h.repos.require(m, dir);
  return { repo, info, session: (await h.sessions.openOrReuse(repo, info)).session };
}
const task = (repo: Repo, key: string): Promise<Feature> =>
  db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: repo.id, key } } });
async function refusal(p: Promise<unknown>): Promise<HarnessError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(HarnessError);
  return e as HarnessError;
}
async function until(cond: () => Promise<boolean>): Promise<void> {
  const stop = Date.now() + 15_000;
  while (!(await cond())) {
    if (Date.now() > stop) throw new Error("condition not met in 15 s");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("two machines on the same worktree path", () => {
  it("each opens, reuses and closes its own session", async () => {
    const { git } = await setup();
    const sa = await open(a, git.dir);
    const sb = await open(b, git.dir);
    expect(sb.info.worktreePath).toBe(sa.info.worktreePath);
    expect(sb.repo.id).toBe(sa.repo.id);
    expect(sb.session.id).not.toBe(sa.session.id);
    expect([sa.session.machineId, sb.session.machineId]).toEqual(["a", "b"]);
    expect((await open(a, git.dir)).session.id).toBe(sa.session.id);

    await h.sessions.close(sa.session.id, { status: "unclean", endCommit: "c", summary: "s", notes: {}, handoffReport: {} });
    expect((await refusal(h.sessions.requireOpen(sa.repo, sa.info))).code).toBe("NO_OPEN_SESSION");
    expect((await h.sessions.requireOpen(sb.repo, sb.info)).id).toBe(sb.session.id);
    expect((await h.sessions.openOrReuse(sb.repo, sb.info)).previous).toBeNull();
    expect((await h.sessions.openOrReuse(sa.repo, sa.info)).previous?.id).toBe(sa.session.id);
  });

  it("each holds its own task, and sees the other's as held elsewhere", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const sa = await open(a, wt);
    const sb = await open(b, wt);
    await h.features.claim(repo, sa.info, sa.session, "F01");
    expect((await refusal(h.features.claim(repo, sa.info, sa.session, "F02"))).code).toBe("WIP_LIMIT");
    await h.features.claim(repo, sb.info, sb.session, "F02");
    expect([(await task(repo, "F01")).claimMachineId, (await task(repo, "F02")).claimMachineId]).toEqual(["a", "b"]);

    const ctx = (await h.context.getContext(b, wt)) as ManagedContext;
    expect(ctx.claim?.key).toBe("F02");
    expect(ctx.activeElsewhere).toEqual([
      { key: "F01", worktreePath: sa.info.worktreePath, machineName: "machine-a", branch: "feat/x", state: "active" },
    ]);

    // A handoff looks at, and notes, only its own machine's task.
    const input = { summary: "s", pauseNote: "from b", completed: [], nextSteps: [], knownIssues: [], force: false };
    expect((await h.checks.handoff(repo, sb.info, sb.session, input)).clean).toBe(true);
    expect((await task(repo, "F01")).pauseNote).toBeNull();
    expect((await task(repo, "F02")).pauseNote).toBe("from b");

    // Without a task of its own, b has nothing to explain: a's unverified claim is not an issue there.
    const again = await open(b, wt);
    await h.features.release(repo, again.info, again.session, "F02", "not_started", "r");
    const { pauseNote: _, ...bare } = input;
    expect((await h.checks.handoff(repo, again.info, again.session, bare)).issues).toEqual([]);
  });

  it("b cannot claim, verify or release a's task, and is told which machine holds it", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const sa = await open(a, wt);
    const sb = await open(b, wt);
    await h.features.claim(repo, sa.info, sa.session, "F01");
    const holder = `${sa.info.worktreePath} on machine-a`;

    expect((await refusal(h.features.claim(repo, sb.info, sb.session, "F01"))).error).toContain(holder);
    for (const p of [
      () => h.features.verify(repo, sb.info, sb.session, "F01"),
      () => h.features.release(repo, sb.info, sb.session, "F01", "not_started", "r"),
    ]) {
      const e = await refusal(p());
      expect(e.code).toBe("INVALID_STATE");
      expect(e.error).toContain(holder);
      expect(e.fix).toContain(holder);
    }
    expect(await task(repo, "F01")).toMatchObject({ state: "active", claimMachineId: "a" });

    // On the same machine the path alone is enough.
    const near = await open(a, git.dir);
    const e = await refusal(h.features.release(repo, near.info, near.session, "F01", "not_started", "r"));
    expect(e.error).toContain(sa.info.worktreePath);
    expect(e.error).not.toContain("machine-a");

    const freed = await h.features.release(repo, sa.info, sa.session, "F01", "not_started", "r");
    expect(freed).toMatchObject({ state: "not_started", claimWorktree: null, claimMachineId: null });
  });

  it("a run on b does not promote a's task, and one on a does", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const sa = await open(a, wt);
    const sb = await open(b, wt);
    const f = await h.features.claim(repo, sa.info, sa.session, "F01");
    const run = await h.runs.runToCompletion({
      repo, sessionId: sb.session.id, machine: b, worktreePath: wt, kind: "feature", command: VERIFY, timeoutSec: 30, exclusive: false, featureId: f.id,
    });
    expect(run).toMatchObject({ status: "passed", machineId: "b" });
    await h.features.applyVerifyResult(f.id, { ...run, cwd: sa.info.worktreePath }, b);
    expect((await task(repo, "F01")).state).toBe("active");

    const done = await h.features.verify(repo, sa.info, sa.session, "F01");
    expect(done.feature).toMatchObject({ state: "passing", claimMachineId: "a" });
    const failed = { ...run, cwd: sa.info.worktreePath, status: "failed" as const, queuedAt: new Date(Date.now() + 1000) };
    await h.features.applyVerifyResult(f.id, failed, b);
    expect((await task(repo, "F01")).regressed).toBe(false);
    await h.features.applyVerifyResult(f.id, { ...failed, machineId: "a" }, a);
    expect((await task(repo, "F01")).regressed).toBe(true);
    await h.features.markMerged(repo, sa.session, "F01");
    expect(await task(repo, "F01")).toMatchObject({ state: "merged", claimWorktree: null, claimMachineId: null });
  });

  it("only a's refresh releases a's vanished worktrees", async () => {
    const { git, repo } = await setup();
    const w1 = await git.worktree("feat/one");
    const w2 = await git.worktree("feat/two");
    const s1 = await open(a, w1);
    const s2 = await open(a, w2);
    await h.features.claim(repo, s1.info, s1.session, "F01");
    await h.features.claim(repo, s2.info, s2.session, "F02");
    await h.features.release(repo, s2.info, s2.session, "F02", "blocked", "waits");
    for (const w of [w1, w2]) await rm(w, { recursive: true, force: true, maxRetries: 5 });

    await h.features.refreshGitState(repo, (await h.repos.require(b, git.dir)).info);
    expect(await task(repo, "F01")).toMatchObject({ state: "active", claimMachineId: "a", claimWorktree: s1.info.worktreePath });
    expect(await task(repo, "F02")).toMatchObject({ state: "blocked", claimMachineId: "a", claimWorktree: s2.info.worktreePath });

    await h.features.refreshGitState(repo, (await h.repos.require(a, git.dir)).info);
    expect(await task(repo, "F01")).toMatchObject({ state: "not_started", claimMachineId: null, claimWorktree: null });
    expect(await task(repo, "F02")).toMatchObject({ state: "blocked", claimMachineId: null, claimWorktree: null });
  });

  it("a pass stays when b lacks its commit, and only a's refresh marks it stale", async () => {
    const { git, repo } = await setup();
    const clone = path.join(path.dirname(git.dir), "clone");
    await git.git(["clone", git.dir, clone]);
    await git.git(["remote", "set-url", "origin", await git.git(["remote", "get-url", "origin"])], clone);
    const wt = await git.worktree("feat/x");
    await git.git(["commit", "--allow-empty", "-m", "work"], wt);
    const sa = await open(a, wt);
    await h.features.claim(repo, sa.info, sa.session, "F01");
    expect((await h.features.verify(repo, sa.info, sa.session, "F01")).feature.state).toBe("passing");
    await git.git(["commit", "--allow-empty", "-m", "more"], wt);

    const { info } = await h.repos.require(b, clone);
    await h.features.refreshGitState(repo, info);
    expect(await task(repo, "F01")).toMatchObject({ state: "passing", stale: false, claimMachineId: "a" });
    await h.features.refreshGitState(repo, sa.info);
    expect(await task(repo, "F01")).toMatchObject({ state: "passing", stale: true });
  });
});

describe("run limits per machine", () => {
  const SLOW = `node -e "setTimeout(() => {}, 2000)"`;
  async function times(ids: string[]) {
    const rows = await Promise.all(ids.map((id) => h.runs.wait(id, 30).then(() => db.prisma.verificationRun.findUniqueOrThrow({ where: { id } }))));
    for (const r of rows) expect(r.status).toBe("passed");
    return rows.map((r) => ({ start: r.startedAt!.getTime(), end: r.finishedAt!.getTime() }));
  }
  const start = (repo: Repo, m: Machine, worktreePath: string, exclusive: boolean) =>
    h.runs.start({ repo, sessionId: null, machine: m, worktreePath, kind: "check", command: SLOW, timeoutSec: 30, exclusive });
  type Span = { start: number; end: number };
  const overlap = (x: Span, y: Span) => x.start < y.end && y.start < x.end;

  it("exclusive runs on two machines overlap; two on one machine do not", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const ids = [await start(repo, a, wt, true), await start(repo, b, wt, true), await start(repo, a, git.dir, true)];
    const [a1, b1, a2] = (await times(ids)) as [Span, Span, Span];
    expect(overlap(a1, a2)).toBe(false);
    expect(overlap(b1, a1) || overlap(b1, a2)).toBe(true);
  });

  it("a full machine does not hold up another, and each has its own limit", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const [w1, w2] = (await times([await start(repo, a, git.dir, false), await start(repo, a, wt, false)])) as [Span, Span];
    expect(overlap(w1, w2)).toBe(true);
    const narrow = machine("a", { max: 1 });
    const first = await start(repo, narrow, git.dir, false);
    await until(async () => (await h.runs.get(first)).status === "running");
    const ids = [first, await start(repo, narrow, wt, false), await start(repo, b, wt, false)];
    const [a1, a2, b1] = (await times(ids)) as [Span, Span, Span];
    expect(overlap(a1, a2)).toBe(false);
    expect(overlap(a1, b1)).toBe(true);
  });
});

describe("a repo on two machines", () => {
  const checkouts = (repoId: string) =>
    db.prisma.repoCheckout.findMany({ where: { repoId }, orderBy: { machineId: "asc" }, select: { machineId: true, localPath: true } });

  it("keeps one local path per machine", async () => {
    const { git, repo } = await setup();
    const clone = path.join(path.dirname(git.dir), "clone");
    await git.git(["clone", git.dir, clone]);
    await git.git(["remote", "set-url", "origin", await git.git(["remote", "get-url", "origin"])], clone);
    const at = (await h.repos.require(a, git.dir)).info.mainCheckoutPath;
    // Several clients of a new machine may arrive at once.
    const found = await Promise.all([1, 2, 3, 4].map(() => h.repos.require(b, clone)));
    expect(new Set(found.map((r) => r.repo.id))).toEqual(new Set([repo.id]));
    const other = found[0]!.info.mainCheckoutPath;
    expect(await checkouts(repo.id)).toEqual([
      { machineId: "a", localPath: at },
      { machineId: "b", localPath: other },
    ]);
    expect((await h.read.repo(repo.id))?.checkouts).toEqual([
      { machineName: "machine-a", localPath: at },
      { machineName: "machine-b", localPath: other },
    ]);
  });

  it("without a remote it belongs to one machine until it is relinked", async () => {
    const git = await fixture(false);
    const repo = await h.repos.init(a, git.dir, { name: "solo" });
    const { info } = await h.repos.require(a, git.dir);
    expect(repo.projectKey).toBe(`path:a:${info.mainCheckoutPath}`);

    const seen = await h.repos.resolve(b, git.dir);
    expect(seen.repo).toBeNull();
    expect(seen.relinkCandidate?.id).toBe(repo.id);
    expect((await refusal(h.repos.require(b, git.dir))).why).toContain(`${info.mainCheckoutPath} on machine-a`);
    expect(await checkouts(repo.id)).toEqual([{ machineId: "a", localPath: info.mainCheckoutPath }]);

    expect(await h.repos.relink(b, git.dir)).toMatchObject({ id: repo.id, projectKey: `path:b:${info.mainCheckoutPath}` });
    expect(await checkouts(repo.id)).toEqual([{ machineId: "b", localPath: info.mainCheckoutPath }]);
    expect((await h.repos.resolve(b, git.dir)).repo?.id).toBe(repo.id);
    expect((await h.repos.resolve(a, git.dir)).repo).toBeNull();
  });

  it("without a remote, this machine's own moved repo is suggested before another machine's", async () => {
    const git = await fixture(false);
    const mine = await h.repos.init(a, git.dir, { name: "mine" });
    await h.repos.init(b, git.dir, { name: "theirs" });
    const clone = path.join(path.dirname(git.dir), "moved");
    await git.git(["clone", git.dir, clone]);
    await git.git(["remote", "remove", "origin"], clone);
    expect((await h.repos.resolve(a, clone)).relinkCandidate?.id).toBe(mine.id);
  });
});

describe("the dashboard's rows", () => {
  it("name the machine and never mix two machines on one path", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x");
    const sa = await open(a, wt);
    const sb = await open(b, wt);
    await h.features.claim(repo, sa.info, sa.session, "F01");
    const run = await db.prisma.verificationRun.create({
      data: {
        repoId: repo.id, machineId: "b", kind: "check", status: "running", command: "c", cwd: sb.info.worktreePath,
        branch: "b", commitSha: "s", dirty: false, pid: process.pid,
      },
    });
    const live = await h.read.live(repo.id);
    expect(live.agents.map((x) => [x.sessionId, x.machineName, x.claim?.key ?? null, x.status])).toEqual([
      [sa.session.id, "machine-a", "F01", "working"],
      [sb.session.id, "machine-b", null, "running_check"],
    ]);
    expect(live.runs).toMatchObject([{ id: run.id, machineName: "machine-b" }]);

    // b's open session does not stand in for a's.
    await h.sessions.abandonIfOpen(sa.session.id);
    const orphan = (await h.read.live(repo.id)).agents.find((x) => x.sessionId === null);
    expect(orphan).toMatchObject({ machineName: "machine-a", status: "orphaned", claim: { key: "F01" } });

    expect((await h.read.features(repo.id)).map((r) => [r.key, r.machineName])).toEqual([["F01", "machine-a"], ["F02", null]]);
    expect((await h.read.sessions(repo.id)).map((s) => s.machineName).sort()).toEqual(["machine-a", "machine-b"]);
    expect(await h.read.session(sb.session.id)).toMatchObject({ id: sb.session.id, machineName: "machine-b", events: [] });
    const detail = await h.read.run(run.id);
    expect(detail).toMatchObject({ machineName: "machine-b", featureKey: null });
    expect(detail).not.toHaveProperty("machine");
    expect((await h.read.listRepos()).find((r) => r.id === repo.id)?.checkouts).toHaveLength(2);
    await db.prisma.verificationRun.update({ where: { id: run.id }, data: { status: "passed" } });
  });
});

describe("paths are opaque", () => {
  /** A machine whose worktree is reported as `shown` while the files are at `dir`. */
  function posix(id: string, shown: string, dir: string): Machine {
    const ops = localOps();
    const real = (p: string) => (p === shown ? dir : p);
    const mapped = Object.fromEntries(
      Object.entries(ops).map(([name, fn]) => [name, (first: unknown, ...rest: unknown[]) =>
        (fn as (...args: unknown[]) => unknown)(typeof first === "string" ? real(first) : first, ...rest)]),
    ) as unknown as MachineOps;
    return machine(id, {
      ops: {
        ...mapped,
        inspectWorktree: async () => ({ ...(await ops.inspectWorktree(dir)), worktreePath: shown, mainCheckoutPath: shown }),
        exec: (req, signal) => ops.exec({ ...req, cwd: real(req.cwd) }, signal),
      },
    });
  }

  async function roundTrip(m: Machine, dir: string, shown: string, repo: Repo) {
    const s = await open(m, dir);
    expect(s.info.worktreePath).toBe(shown);
    await h.features.claim(repo, s.info, s.session, "F01");
    const { run } = await h.features.verify(repo, s.info, s.session, "F01");
    expect(run.status).toBe("passed");
    expect((await h.read.features(repo.id)).find((r) => r.key === "F01")).toMatchObject({ state: "passing", claimWorktree: shown });
    expect((await h.read.session(s.session.id))?.worktreePath).toBe(shown);
    expect((await h.read.run(run.id))?.cwd).toBe(shown);
    expect((await h.repos.require(m, dir)).info.worktreePath).toBe(shown);
  }

  it("a path with spaces and Vietnamese characters", async () => {
    const { git, repo } = await setup();
    const wt = await git.worktree("feat/x", "Dự án mới của tôi");
    const { worktreePath } = await a.ops.inspectWorktree(wt);
    expect(worktreePath.endsWith("/Dự án mới của tôi".toLowerCase()) || worktreePath.endsWith("/Dự án mới của tôi")).toBe(true);
    await roundTrip(a, wt, worktreePath, repo);
  });

  it("a POSIX path of another machine", async () => {
    const { git, repo } = await setup();
    await git.git(["switch", "-c", "feat/x"]);
    await roundTrip(posix("b", "/home/x/a b", git.dir), git.dir, "/home/x/a b", repo);
    expect((await h.read.repo(repo.id))?.checkouts).toContainEqual({ machineName: "machine-b", localPath: "/home/x/a b" });
  });
});
