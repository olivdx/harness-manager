import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FeatureState, Prisma, Repo, RunStatus } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { createTestDb, type TestDb } from "../testing/index.js";
import { liveStatus, ReadService } from "./read.js";

let db: TestDb;
let svc: ReadService;
const NOW = new Date("2026-06-15T12:00:00.000Z");

function deps(): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, now: () => NOW };
}
function newRepo(extra: Partial<Prisma.RepoUncheckedCreateInput> = {}): Promise<Repo> {
  const id = randomUUID();
  return db.prisma.repo.create({ data: { projectKey: id, rootCommit: id, name: `r-${id}`, ...extra } });
}
let n = 0;
function feat(repoId: string, state: FeatureState, extra: Record<string, unknown> = {}) {
  n++;
  return db.prisma.feature.create({
    data: { repoId, key: `F${n}`, behavior: `b${n}`, verification: "true", state, ...extra },
  });
}
function run(repoId: string, status: RunStatus, extra: Record<string, unknown> = {}) {
  return db.prisma.verificationRun.create({
    data: {
      machineId: "local", repoId,
      kind: "feature",
      status,
      command: "true",
      cwd: "/wt/a",
      branch: "b",
      commitSha: "abc",
      dirty: false,
      ...extra,
    },
  });
}
function session(repoId: string, worktreePath: string, extra: Record<string, unknown> = {}) {
  return db.prisma.session.create({
    data: { machineId: "local", repoId, worktreePath, branch: "feat/x", startCommit: "c0", pid: 1, ...extra },
  });
}

beforeAll(async () => {
  db = await createTestDb();
  svc = new ReadService(deps());
}, 120_000);
afterAll(async () => {
  await db.dispose();
});

describe("liveStatus", () => {
  const at = (ms: number) => new Date(NOW.getTime() - ms);
  it("is working under 5 minutes, quiet from exactly 5", () => {
    expect(liveStatus({ lastEventAt: at(4 * 60_000 + 59_000), hasActiveRun: false, now: NOW })).toBe("working");
    expect(liveStatus({ lastEventAt: at(5 * 60_000), hasActiveRun: false, now: NOW })).toBe("quiet");
    expect(liveStatus({ lastEventAt: at(5 * 60_000 + 1000), hasActiveRun: false, now: NOW })).toBe("quiet");
    expect(liveStatus({ lastEventAt: null, hasActiveRun: false, now: NOW })).toBe("quiet");
  });
  it("an active run wins", () => {
    expect(liveStatus({ lastEventAt: at(3_600_000), hasActiveRun: true, now: NOW })).toBe("running_check");
  });
  it("a recent file change counts like a recent tool call", () => {
    const old = { lastEventAt: at(3_600_000), hasActiveRun: false, now: NOW };
    expect(liveStatus({ ...old, lastChangeAt: at(4 * 60_000) })).toBe("working");
    expect(liveStatus({ ...old, lastChangeAt: at(5 * 60_000) })).toBe("quiet");
    expect(liveStatus({ ...old, lastChangeAt: null })).toBe("quiet");
    expect(liveStatus({ lastEventAt: at(1000), lastChangeAt: at(3_600_000), hasActiveRun: false, now: NOW })).toBe("working");
  });
});

describe("listRepos / repo", () => {
  it("counts per repo", async () => {
    const repo = await newRepo({ hardConstraints: ["no x"], checkCommands: [{ name: "t", command: "t", timeoutSec: 5, exclusive: false }] });
    await feat(repo.id, "passing");
    await feat(repo.id, "merged");
    await feat(repo.id, "not_started");
    await feat(repo.id, "not_started");
    await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: `/wt/${repo.id}/a` });
    const s = await session(repo.id, `/wt/${repo.id}/a`);
    await session(repo.id, "/wt/old", { status: "unclean" });
    await run(repo.id, "running");
    await run(repo.id, "queued");
    await run(repo.id, "passed");
    const seen = new Date("2026-06-15T11:00:00.000Z");
    await db.prisma.session.update({ where: { id: s.id }, data: { lastSeenAt: seen } });
    await db.prisma.session.updateMany({ where: { repoId: repo.id, worktreePath: "/wt/old" }, data: { lastSeenAt: new Date("2026-06-01T00:00:00.000Z") } });
    await newRepo(); // an unrelated empty repo must not leak in

    const sum = (await svc.listRepos()).find((r) => r.id === repo.id)!;
    expect(sum).toMatchObject({
      tasksDone: 2,
      tasksTotal: 5,
      agentsLive: 1,
      runsActive: 2,
      readyToMerge: 1,
      uncleanSessions: 1,
    });
    expect(sum.lastActivityAt?.toISOString()).toBe(seen.toISOString());

    const detail = (await svc.repo(repo.id))!;
    expect(detail.hardConstraints).toEqual(["no x"]);
    expect(detail.checkCommands).toHaveLength(1);
    expect(detail.queue).toEqual({ not_started: 2, active: 1, blocked: 0, passing: 1, merged: 1 });
  });

  it("returns null / [] for unknown ids and zeros for an empty repo", async () => {
    expect(await svc.repo("nope")).toBeNull();
    expect(await svc.session("nope")).toBeNull();
    expect(await svc.run("nope")).toBeNull();
    expect(await svc.doc("nope", "x")).toBeNull();
    expect(await svc.features("nope")).toEqual([]);
    const repo = await newRepo();
    const sum = (await svc.listRepos()).find((r) => r.id === repo.id)!;
    expect(sum).toMatchObject({ tasksDone: 0, tasksTotal: 0, agentsLive: 0, lastActivityAt: null });
    expect(await svc.features(repo.id)).toEqual([]);
    expect(await svc.sessions(repo.id)).toEqual([]);
    expect(await svc.docs(repo.id)).toEqual([]);
    expect(await svc.decisions(repo.id)).toEqual([]);
    expect(await svc.agents(repo.id)).toEqual([]);
    expect(await svc.notes(repo.id)).toMatchObject({ knownIssues: [], nextSteps: [] });
    expect((await svc.runStats(repo.id, 14, NOW)).every((d) => d.passed === 0 && d.failed === 0)).toBe(true);
    expect(await svc.live(repo.id, NOW)).toEqual({ agents: [], runs: [], readyToMerge: { total: 0, byRepo: {} } });
  });

  it("lastActivityAt is the latest session lastSeenAt or run finish of that repo only, without reading events", async () => {
    const a = await newRepo();
    const b = await newRepo();
    const at = (iso: string) => new Date(`2026-06-15T${iso}:00.000Z`);
    const old = await session(a.id, `/wt/${a.id}/1`, { status: "clean", lastSeenAt: at("09:00") });
    await session(a.id, `/wt/${a.id}/2`, { lastSeenAt: at("10:00") });
    await session(b.id, `/wt/${b.id}/1`, { lastSeenAt: at("11:30") }); // later, but another repo
    // An event row alone no longer counts: activity comes from the Session row the tool call touched.
    await db.prisma.sessionEvent.create({ data: { sessionId: old.id, kind: "tool_call", name: "x", ok: true, at: at("23:00") } });

    const pick = async (id: string) => (await svc.listRepos()).find((r) => r.id === id)!.lastActivityAt?.toISOString();
    expect((await svc.repo(a.id))!.lastActivityAt?.toISOString()).toBe(at("10:00").toISOString());
    expect(await pick(a.id)).toBe(at("10:00").toISOString());
    expect((await svc.repo(b.id))!.lastActivityAt?.toISOString()).toBe(at("11:30").toISOString());

    // A run that finished after the last tool call (async verify) moves it forward.
    await run(a.id, "passed", { finishedAt: at("10:45") });
    expect((await svc.repo(a.id))!.lastActivityAt?.toISOString()).toBe(at("10:45").toISOString());
    expect(await pick(a.id)).toBe(at("10:45").toISOString());
  });
});

describe("live", () => {
  it("reports sessions with status/claim, orphaned claims and active runs", async () => {
    const repo = await newRepo();
    const wa = `/wt/${repo.id}/a`, wo = `/wt/${repo.id}/o`, wz = `/wt/${repo.id}/z`;
    const f1 = await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: wa, claimBranch: "feat/a" });
    await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: wo, claimBranch: "feat/o" });
    const s = await session(repo.id, wa);
    await db.prisma.sessionEvent.create({
      data: { sessionId: s.id, kind: "tool_call", name: "harness_x", ok: false, at: new Date(NOW.getTime() - 60_000) },
    });
    await run(repo.id, "running", {
      featureId: f1.id,
      cwd: wz,
      startedAt: new Date(NOW.getTime() - 30_000),
    });
    await run(repo.id, "queued", { queuedAt: new Date(NOW.getTime() - 10_000), cwd: wz });
    await run(repo.id, "passed");

    const { agents, runs } = await svc.live(repo.id, NOW);
    const open = agents.find((a) => a.sessionId === s.id)!;
    expect(open.status).toBe("working");
    expect(open.claim).toMatchObject({ key: f1.key, state: "active" });
    expect(open.lastEvent).toMatchObject({ name: "harness_x", ok: false });
    expect(open.pauseNote).toBeNull();
    const orphan = agents.find((a) => a.status === "orphaned")!;
    expect(orphan).toMatchObject({ sessionId: null, startedAt: null, lastEvent: null, worktreePath: wo, pauseNote: null });
    expect(agents).toHaveLength(2);
    expect(runs.map((r) => [r.status, r.elapsedMs]).sort()).toEqual([
      ["queued", 10_000],
      ["running", 30_000],
    ]);
    expect(runs.find((r) => r.status === "running")!.featureKey).toBe(f1.key);

    // run in the session's worktree flips it to running_check
    await run(repo.id, "running", { cwd: wa });
    const again = await svc.live(repo.id, NOW);
    expect(again.agents.find((a) => a.sessionId === s.id)!.status).toBe("running_check");
  });

  it("without an open session: a blocked claim is left out, a paused one shows its note, a crashed one is orphaned", async () => {
    const repo = await newRepo();
    const wt = (n: string) => `/wt/${repo.id}/${n}`;
    const blocked = await feat(repo.id, "blocked", { claimMachineId: "local", claimWorktree: wt("b"), claimBranch: "feat/b", blockedReason: "needs a key" });
    const paused = await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: wt("p"), claimBranch: "feat/p", pauseNote: "tests half written" });
    const crashed = await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: wt("c"), claimBranch: "feat/c" });

    const { agents } = await svc.live(repo.id, NOW);
    expect(agents.find((a) => a.claim?.key === blocked.key)).toBeUndefined();
    expect(agents.find((a) => a.claim?.key === paused.key)).toMatchObject({
      sessionId: null,
      status: "paused",
      pauseNote: "tests half written",
      worktreePath: wt("p"),
      branch: "feat/p",
    });
    expect(agents.find((a) => a.claim?.key === crashed.key)).toMatchObject({
      sessionId: null,
      status: "orphaned",
      pauseNote: null,
      worktreePath: wt("c"),
    });
    expect(agents).toHaveLength(2);

    // A blocked claim still shows as the claim of a session open in its worktree.
    const s = await session(repo.id, wt("b"));
    const withSession = await svc.live(repo.id, NOW);
    expect(withSession.agents.find((a) => a.sessionId === s.id)!.claim).toMatchObject({ key: blocked.key, state: "blocked" });
  });

  it("counts the tasks ready to merge, in total and per repo", async () => {
    const a = await newRepo();
    const b = await newRepo();
    await feat(a.id, "passing");
    await feat(a.id, "passing");
    await feat(a.id, "merged");
    await feat(a.id, "active");
    await feat(b.id, "passing");

    expect((await svc.live(a.id, NOW)).readyToMerge).toEqual({ total: 2, byRepo: { [a.id]: 2 } });
    const all = (await svc.live(undefined, NOW)).readyToMerge;
    expect(all.byRepo[a.id]).toBe(2);
    expect(all.byRepo[b.id]).toBe(1);
    expect(all.total).toBe(Object.values(all.byRepo).reduce((n, c) => n + c, 0));
  });
});

describe("progress", () => {
  it("goes with active tasks, on their live row and in the task list, and keeps a silent agent working", async () => {
    const repo = await newRepo();
    const wt = (n: string) => `/wt/${repo.id}/${n}`;
    const claim = (n: string) => ({ claimMachineId: "local", claimWorktree: wt(n), claimBranch: "feat/x" });
    const silent = await feat(repo.id, "active", claim("silent"));
    const paused = await feat(repo.id, "active", { ...claim("paused"), pauseNote: "later" });
    const blocked = await feat(repo.id, "blocked", claim("blocked"));
    const unread = await feat(repo.id, "active", claim("unread"));
    await session(repo.id, wt("silent"));
    await session(repo.id, wt("blocked"));
    await session(repo.id, wt("unread"));
    const progress = { commits: 3, files: 12, changedAt: new Date(NOW.getTime() - 40_000) };
    const reader = new ReadService(deps(), undefined, { of: (id) => (id === unread.id ? null : progress) });

    const { agents } = await reader.live(repo.id, NOW);
    const row = (key: string) => agents.find((a) => a.claim?.key === key)!;
    expect(row(silent.key)).toMatchObject({ status: "working", progress });
    expect(row(paused.key)).toMatchObject({ status: "paused", progress });
    expect(row(blocked.key)).toMatchObject({ status: "quiet", progress: null });
    expect(row(unread.key)).toMatchObject({ status: "quiet", progress: null });

    const rows = await reader.features(repo.id);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.progress]))).toEqual({
      [silent.key]: progress,
      [paused.key]: progress,
      [blocked.key]: null,
      [unread.key]: null,
    });
  });
});

describe("live repo filter", () => {
  it("live(repoId) excludes other repos; live() includes both", async () => {
    const seed = async () => {
      const repo = await newRepo();
      const wt = `/wt/${repo.id}/a`;
      const f = await feat(repo.id, "active", { claimMachineId: "local", claimWorktree: wt });
      const s = await session(repo.id, wt);
      const r = await run(repo.id, "running", { cwd: `/wt/${repo.id}/z`, startedAt: NOW });
      return { repo, f, s, r };
    };
    const A = await seed();
    const B = await seed();
    const only = await svc.live(A.repo.id, NOW);
    expect(only.agents.map((a) => a.sessionId)).toEqual([A.s.id]);
    expect(only.agents.every((a) => a.repoId === A.repo.id && a.claim?.key !== B.f.key)).toBe(true);
    expect(only.runs.map((r) => r.id)).toEqual([A.r.id]);
    const all = await svc.live(undefined, NOW);
    const ids = all.agents.map((a) => a.sessionId);
    expect(ids).toEqual(expect.arrayContaining([A.s.id, B.s.id]));
    expect(all.runs.map((r) => r.id)).toEqual(expect.arrayContaining([A.r.id, B.r.id]));
  });
});

describe("runStats", () => {
  it("buckets finished runs by UTC day", async () => {
    const repo = await newRepo();
    const day = new Date("2026-06-14T23:59:00.000Z");
    await run(repo.id, "passed", { finishedAt: day });
    await run(repo.id, "timed_out", { finishedAt: day });
    await run(repo.id, "running", { finishedAt: day });
    await run(repo.id, "passed", { finishedAt: new Date("2026-05-01T00:00:00.000Z") });
    const stats = await svc.runStats(repo.id, 14, NOW);
    expect(stats).toHaveLength(14);
    expect(stats[0]!.date).toBe("2026-06-02");
    expect(stats[13]!.date).toBe("2026-06-15");
    expect(stats.find((d) => d.date === "2026-06-14")).toEqual({ date: "2026-06-14", passed: 1, failed: 1 });
    expect(stats.reduce((a, d) => a + d.passed + d.failed, 0)).toBe(2);
    expect(await svc.runStats(repo.id, 30, NOW)).toHaveLength(30);
  });
});

describe("features / timeline / session / run", () => {
  it("shapes feature rows", async () => {
    const repo = await newRepo();
    const passed = await run(repo.id, "passed", { diffStat: { files: 2, insertions: 5, deletions: 1 }, durationMs: 40 });
    const f = await feat(repo.id, "passing", {
      description: "- [ ] Step 1",
      dependsOn: ["F0"],
      requiredSkills: ["kit:alpha"],
      verificationEditedAt: NOW,
      passedRunId: passed.id,
    });
    await db.prisma.verificationRun.update({ where: { id: passed.id }, data: { featureId: f.id } });
    const g = await feat(repo.id, "not_started");
    const rows = await svc.features(repo.id);
    const fr = rows.find((r) => r.id === f.id)!;
    expect(fr.verificationEdited).toBe(true);
    expect(fr.description).toBe("- [ ] Step 1");
    expect(fr.dependsOn).toEqual(["F0"]);
    expect(fr.requiredSkills).toEqual(["kit:alpha"]);
    expect(fr.passedRun).toEqual({ id: passed.id, commitSha: "abc", branch: "b", diffStat: { files: 2, insertions: 5, deletions: 1 } });
    expect(fr.lastRun).toMatchObject({ id: passed.id, status: "passed", durationMs: 40 });
    const gr = rows.find((r) => r.id === g.id)!;
    expect(gr).toMatchObject({ description: null, verificationEdited: false, lastRun: null, passedRun: null });

    const s = await session(repo.id, `/wt/${repo.id}/t`);
    await db.prisma.sessionEvent.createMany({
      data: [
        { sessionId: s.id, kind: "state_change", name: `${f.key}: active→passing`, ok: true, at: new Date("2026-06-01T10:00:00Z") },
        { sessionId: s.id, kind: "state_change", name: `${g.key}: x→y`, ok: true },
        { sessionId: s.id, kind: "tool_call", name: "b", ok: true, at: new Date("2026-06-01T09:00:00Z") },
      ],
    });
    const tl = await svc.featureTimeline(f.id);
    expect(tl.map((t) => t.kind).sort()).toEqual(["run", "state_change"]);
    expect(tl.find((t) => t.kind === "run")!.runId).toBe(passed.id);

    const detail = (await svc.session(s.id))!;
    expect(detail.events.map((e) => e.name)[0]).toBe("b");
    expect(detail.events.map((e) => e.at.getTime())).toEqual([...detail.events.map((e) => e.at.getTime())].sort((a, b) => a - b));
    expect((await svc.run(passed.id))!.featureKey).toBe(f.key);
  });

  it("loads the passed run without its output tails", async () => {
    const repo = await newRepo();
    const passed = await run(repo.id, "passed", { stdoutTail: "o".repeat(5000), stderrTail: "e".repeat(5000) });
    await feat(repo.id, "passing", { passedRunId: passed.id });
    // Capture what the feature query really pulls from Postgres, before the read model shapes it.
    let loaded: Array<Record<string, unknown>> = [];
    const spy = db.prisma.$extends({
      query: {
        feature: {
          async findMany({ args, query }) {
            const rows = await query(args);
            loaded = rows as unknown as Array<Record<string, unknown>>;
            return rows;
          },
        },
      },
    });
    const rows = await new ReadService({ ...deps(), prisma: spy as unknown as HarnessDeps["prisma"] }).features(repo.id);
    expect(rows[0]!.passedRun).toEqual({ id: passed.id, commitSha: "abc", branch: "b", diffStat: null });
    expect(loaded).toHaveLength(1);
    const pr = loaded[0]!.passedRun as Record<string, unknown>;
    expect(pr.id).toBe(passed.id);
    expect(pr).not.toHaveProperty("stdoutTail");
    expect(pr).not.toHaveProperty("stderrTail");
  });
});
