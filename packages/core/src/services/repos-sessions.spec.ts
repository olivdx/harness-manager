import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPrisma } from "../db/client.js";
import { HarnessError } from "../errors.js";
import type { HarnessDeps } from "../harness.js";
import { createGitRepo, createTestDb, testMachine, type GitFixture, type TestDb } from "../testing/index.js";
import { recordEvent } from "./events.js";
import { RepoService } from "./repos.js";
import { SessionService } from "./sessions.js";

let db: TestDb;
const fixtures: GitFixture[] = [];
const extra: { $disconnect(): Promise<void> }[] = [];
const PID = process.pid;

function deps(over: Partial<HarnessDeps> = {}): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: PID, now: () => new Date(), ...over };
}
async function fixture(dirName?: string): Promise<GitFixture> {
  const g = await createGitRepo(dirName ? { dirName } : {});
  // The fixture's root commit is identical across fixtures created in the same second: make it unique.
  await g.git(["commit", "--amend", "-m", randomUUID()]);
  fixtures.push(g);
  return g;
}
async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HarnessError) return e.code;
    throw e;
  }
  return "NO_ERROR";
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  for (const c of extra) await c.$disconnect();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

describe("RepoService", () => {
  it("init twice -> ALREADY_REGISTERED; seeds agents and notes", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, { name: "r1", hardConstraints: [], checkCommands: [] });
    expect(repo.status).toBe("initializing");
    expect(await db.prisma.agent.count({ where: { repoId: repo.id } })).toBe(4);
    expect(await db.prisma.repoNotes.findUnique({ where: { repoId: repo.id } })).not.toBeNull();
    try {
      await repos.init(testMachine, g.dir, { name: "r1", hardConstraints: [], checkCommands: [] });
      expect.unreachable();
    } catch (e) {
      expect((e as HarnessError).code).toBe("ALREADY_REGISTERED");
      expect((e as HarnessError).fix).toContain("harness_update_config");
    }
  });

  it("resolve from a linked worktree gives the same repo; unregistered gives null", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, { name: "r2", hardConstraints: [], checkCommands: [] });
    const wt = await g.worktree("feat");
    const r = await repos.resolve(testMachine, wt);
    expect(r.repo?.id).toBe(repo.id);
    expect(r.info.worktreePath).not.toBe(r.info.mainCheckoutPath);

    const other = await fixture();
    const u = await repos.resolve(testMachine, other.dir);
    expect(u.repo).toBeNull();
    expect(u.relinkCandidate).toBeNull();
    expect(await codeOf(repos.require(testMachine, other.dir))).toBe("REPO_NOT_REGISTERED");
  });

  it("rewritten history -> relinkCandidate, relink updates rootCommit", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, { name: "r3", hardConstraints: [], checkCommands: [] });
    await g.git(["checkout", "--orphan", "new"]);
    await g.commit({ "b.txt": "b" }, "fresh root");
    await g.git(["branch", "-D", "main"]);
    await g.git(["branch", "-m", "new", "main"]);

    const r = await repos.resolve(testMachine, g.dir);
    expect(r.repo).toBeNull();
    expect(r.relinkCandidate?.id).toBe(repo.id);
    const err = await repos.require(testMachine, g.dir).catch((e: HarnessError) => e);
    expect((err as HarnessError).fix).toContain("harness_relink");

    const relinked = await repos.relink(testMachine, g.dir);
    expect(relinked.id).toBe(repo.id);
    expect(relinked.rootCommit).toBe(r.info.rootCommit);
    expect((await repos.resolve(testMachine, g.dir)).repo?.id).toBe(repo.id);
  });

  it("relink with no candidate -> REPO_NOT_REGISTERED", async () => {
    const g = await fixture();
    expect(await codeOf(new RepoService(deps()).relink(testMachine, g.dir))).toBe("REPO_NOT_REGISTERED");
  });

  it("updateConfig changes only present keys", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, { name: "r5", hardConstraints: ["x"], checkCommands: [], setupCommand: "pnpm i" });
    const up = await repos.updateConfig(repo, { description: "d" });
    expect(up.description).toBe("d");
    expect(up.hardConstraints).toEqual(["x"]);
    expect(up.setupCommand).toBe("pnpm i");
    expect(await repos.mainBranch(up, (await repos.resolve(testMachine, g.dir)).info)).toBe("main");
  });

  it("stores debugPatterns and traceGuard, and rejects invalid ones with VALIDATION", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, {
      name: "r6", hardConstraints: [], checkCommands: [], traceGuard: { files: ["**/AGENTS.md"] },
    });
    expect(repo.traceGuard).toEqual({ files: ["**/AGENTS.md"] });
    expect(repo.debugPatterns).toEqual([]);
    const up = await repos.updateConfig(repo, { debugPatterns: [{ pattern: "breakpoint\\(", extensions: ["py"] }] });
    expect(up.debugPatterns).toEqual([{ pattern: "breakpoint\\(", extensions: ["py"] }]);
    expect(up.traceGuard).toEqual({ files: ["**/AGENTS.md"] });

    const bad = await repos.updateConfig(repo, { debugPatterns: [{ pattern: "print(" }] }).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(HarnessError);
    expect((bad as HarnessError).code).toBe("VALIDATION");
    expect((bad as HarnessError).error).toContain("print(");
    expect(await codeOf(repos.updateConfig(repo, { traceGuard: { files: [] } }))).toBe("VALIDATION");
    expect(await codeOf(repos.updateConfig(repo, { traceGuard: { commits: ["(x"] } }))).toBe("VALIDATION");
    const g2 = await fixture();
    expect(await codeOf(repos.init(testMachine, g2.dir, { name: "r7", hardConstraints: [], checkCommands: [], debugPatterns: [] }))).toBe(
      "VALIDATION",
    );
    const stored = await db.prisma.repo.findUniqueOrThrow({ where: { id: repo.id } });
    expect(stored.debugPatterns).toEqual([{ pattern: "breakpoint\\(", extensions: ["py"] }]);
  });
});

describe("repo identity", () => {
  const cfg = (name: string) => ({ name, hardConstraints: [], checkCommands: [] });
  const https = (project: string) => `https://gitlab.example.invalid/team/${project}.git`;
  const ssh = (project: string) => `git@gitlab.example.invalid:team/${project}.git`;
  const key = (project: string) => `gitlab.example.invalid/team/${project}`;

  /** A fixture whose origin is `remote`. */
  async function hosted(remote: string): Promise<GitFixture> {
    const g = await fixture();
    await g.git(["remote", "add", "origin", remote]);
    return g;
  }
  /** A clone of `g` next to it (removed with it), sharing its root commit. */
  async function cloneOf(g: GitFixture, remote: string): Promise<string> {
    const dir = path.join(path.dirname(g.dir), `clone-${randomUUID()}`);
    await g.git(["clone", g.dir, dir]);
    await g.git(["remote", "set-url", "origin", remote], dir);
    return dir;
  }
  async function rewriteHistory(g: GitFixture): Promise<void> {
    await g.git(["checkout", "--orphan", "new"]);
    await g.commit({ "b.txt": "b" }, `fresh root ${randomUUID()}`);
    await g.git(["branch", "-D", "main"]);
    await g.git(["branch", "-m", "new", "main"]);
  }

  it("same root commit, different projects -> two repos", async () => {
    const [pa, pb] = [randomUUID(), randomUUID()];
    const a = await hosted(https(pa));
    const b = await cloneOf(a, https(pb));
    const repos = new RepoService(deps());
    const ra = await repos.init(testMachine, a.dir, cfg("a"));

    const before = await repos.resolve(testMachine, b);
    expect(before.repo).toBeNull();
    expect(before.relinkCandidate).toBeNull();

    const rb = await repos.init(testMachine, b, cfg("b"));
    expect(rb.id).not.toBe(ra.id);
    expect(rb.rootCommit).toBe(ra.rootCommit);
    expect([ra.projectKey, rb.projectKey]).toEqual([key(pa), key(pb)]);
    expect((await repos.resolve(testMachine, a.dir)).repo?.id).toBe(ra.id);
    expect((await repos.resolve(testMachine, b)).repo?.id).toBe(rb.id);
  });

  it("opening a sibling leaves the other repo unchanged", async () => {
    const a = await hosted(https(randomUUID()));
    const b = await cloneOf(a, https(randomUUID()));
    const repos = new RepoService(deps());
    const ra = await repos.init(testMachine, a.dir, cfg("a"));
    await repos.resolve(testMachine, b);
    expect(await db.prisma.repo.findUniqueOrThrow({ where: { id: ra.id } })).toEqual(ra);
  });

  it("SSH and HTTPS clones of one project -> one repo", async () => {
    const project = randomUUID();
    const a = await hosted(https(project));
    const b = await cloneOf(a, ssh(project));
    const repos = new RepoService(deps());
    const ra = await repos.init(testMachine, a.dir, cfg("a"));
    expect((await repos.resolve(testMachine, b)).repo?.id).toBe(ra.id);
    expect(await codeOf(repos.init(testMachine, b, cfg("b")))).toBe("ALREADY_REGISTERED");
  });

  it("remote added, then removed in place -> same repo, key kept", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, cfg("g"));
    expect(repo.projectKey).toBe(`path:local:${(await repos.resolve(testMachine, g.dir)).info.mainCheckoutPath}`);

    const project = randomUUID();
    await g.git(["remote", "add", "origin", https(project)]);
    expect((await repos.resolve(testMachine, g.dir)).repo).toMatchObject({ id: repo.id, projectKey: key(project) });
    await g.git(["remote", "remove", "origin"]);
    expect((await repos.resolve(testMachine, g.dir)).repo).toMatchObject({ id: repo.id, projectKey: key(project) });
    expect(await codeOf(repos.init(testMachine, g.dir, cfg("again")))).toBe("ALREADY_REGISTERED");
  });

  it("remote changed to another project -> asks; relink moves the repo there", async () => {
    const g = await hosted(https(randomUUID()));
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, cfg("g"));
    const renamed = randomUUID();
    await g.git(["remote", "set-url", "origin", ssh(renamed)]);

    const r = await repos.resolve(testMachine, g.dir);
    expect(r.repo).toBeNull();
    expect(r.relinkCandidate?.id).toBe(repo.id);
    expect(await db.prisma.repo.findUniqueOrThrow({ where: { id: repo.id } })).toEqual(repo);
    expect(await repos.relink(testMachine, g.dir)).toMatchObject({ id: repo.id, projectKey: key(renamed), remoteUrl: ssh(renamed) });
    expect((await repos.resolve(testMachine, g.dir)).repo?.id).toBe(repo.id);
  });

  it("a clone re-pointed to a new project does not take over the original repo", async () => {
    const [pa, pb] = [randomUUID(), randomUUID()];
    const a = await hosted(https(pa));
    const b = await cloneOf(a, https(pa));
    const repos = new RepoService(deps());
    const ra = await repos.init(testMachine, a.dir, cfg("a"));
    // The clone was opened last, so the repo's local path is the clone's folder.
    expect((await repos.resolve(testMachine, b)).repo?.id).toBe(ra.id);
    await a.git(["remote", "set-url", "origin", https(pb)], b);

    expect((await repos.resolve(testMachine, b)).repo).toBeNull();
    expect((await repos.resolve(testMachine, a.dir)).repo).toMatchObject({ id: ra.id, projectKey: key(pa) });
    const rb = await repos.init(testMachine, b, cfg("b"));
    expect(rb.id).not.toBe(ra.id);
    expect((await repos.resolve(testMachine, a.dir)).repo?.id).toBe(ra.id);
  });

  it("relink without a remote keeps the hosted project key", async () => {
    const project = randomUUID();
    const g = await hosted(https(project));
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, cfg("g"));
    await g.git(["remote", "remove", "origin"]);
    await rewriteHistory(g);
    expect((await repos.resolve(testMachine, g.dir)).relinkCandidate?.id).toBe(repo.id);
    expect(await repos.relink(testMachine, g.dir)).toMatchObject({ id: repo.id, projectKey: key(project) });
    expect((await repos.resolve(testMachine, g.dir)).repo?.id).toBe(repo.id);
  });

  it("history rewritten, same remote -> same repo", async () => {
    const g = await hosted(https(randomUUID()));
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, cfg("g"));
    await rewriteHistory(g);
    const r = await repos.resolve(testMachine, g.dir);
    expect(r.repo?.id).toBe(repo.id);
    expect(r.relinkCandidate).toBeNull();
    expect(r.info.rootCommit).not.toBe(repo.rootCommit);
    expect(r.repo?.rootCommit).toBe(r.info.rootCommit);
  });

  it("no remote, folder moved -> relink", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    const repo = await repos.init(testMachine, g.dir, cfg("g"));
    const moved = `${g.dir}-moved`;
    await rename(g.dir, moved);

    const r = await repos.resolve(testMachine, moved);
    expect(r.repo).toBeNull();
    expect(r.relinkCandidate?.id).toBe(repo.id);
    const relinked = await repos.relink(testMachine, moved);
    expect(relinked).toMatchObject({
      id: repo.id,
      projectKey: `path:local:${r.info.mainCheckoutPath}`,
    });
    expect(await db.prisma.repoCheckout.findMany({ where: { repoId: repo.id } })).toEqual([
      { repoId: repo.id, machineId: "local", localPath: r.info.mainCheckoutPath },
    ]);
    expect((await repos.resolve(testMachine, moved)).repo?.id).toBe(repo.id);
  });

  it("no remote, history rewritten -> init points to harness_relink", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    await repos.init(testMachine, g.dir, cfg("g"));
    await rewriteHistory(g);
    const err = (await repos.init(testMachine, g.dir, cfg("again")).catch((e: unknown) => e)) as HarnessError;
    expect(err.code).toBe("ALREADY_REGISTERED");
    expect(err.fix).toContain("harness_relink");
  });

  it("two inits at once -> one repo, one ALREADY_REGISTERED", async () => {
    const g = await hosted(https(randomUUID()));
    const repos = new RepoService(deps());
    const codes = await Promise.all([codeOf(repos.init(testMachine, g.dir, cfg("x"))), codeOf(repos.init(testMachine, g.dir, cfg("y")))]);
    expect(codes.sort()).toEqual(["ALREADY_REGISTERED", "NO_ERROR"]);
  });
});

describe("SessionService", () => {
  async function setup(name: string, dirName?: string) {
    const g = await fixture(dirName);
    const repos = new RepoService(deps());
    const sessions = new SessionService(deps());
    await repos.init(testMachine, g.dir, { name, hardConstraints: [], checkCommands: [] });
    const { repo, info } = await repos.require(testMachine, g.dir);
    return { g, repos, sessions, repo, info };
  }

  it("openOrReuse twice reuses and keeps startCommit; previous is the last closed", async () => {
    const { g, sessions, repo, info } = await setup("s1");
    const a = await sessions.openOrReuse(repo, info);
    expect(a.reused).toBe(false);
    expect(a.previous).toBeNull();
    await g.commit({ "c.txt": "c" }, "second");
    const info2 = { ...info, headSha: await g.git(["rev-parse", "HEAD"]) };
    const b = await sessions.openOrReuse(repo, info2);
    expect(b.reused).toBe(true);
    expect(b.session.id).toBe(a.session.id);
    expect(b.session.startCommit).toBe(info.headSha);

    await sessions.close(a.session.id, {
      status: "clean", endCommit: info2.headSha, summary: "s", notes: {}, handoffReport: {},
    });
    const c = await sessions.openOrReuse(repo, info2);
    expect(c.reused).toBe(false);
    expect(c.previous?.id).toBe(a.session.id);
    expect(c.previous?.endedAt).not.toBeNull();
  });

  it.skipIf(process.platform !== "win32")("path variants map to the same session", async () => {
    const { g, repos, sessions, repo, info } = await setup("s2");
    const a = await sessions.openOrReuse(repo, info);
    const win = g.dir.replace(/\//g, "\\");
    const variants = [
      win[0]!.toUpperCase() + win.slice(1) + "\\",
      win[0]!.toLowerCase() + win.slice(1).replace(/\\/g, "/"),
      g.dir.toLowerCase().replace(/\\/g, "/"),
      g.dir.toLowerCase().replace(/\\/g, "/") + "/",
      g.dir.replace(/\\/g, "/") + "/",
    ];
    for (const v of variants) {
      const r = await repos.require(testMachine, v);
      expect(r.info.worktreePath, v).toBe(info.worktreePath);
      const s = await sessions.openOrReuse(r.repo, r.info);
      expect(s.reused, v).toBe(true);
      expect(s.session.id, v).toBe(a.session.id);
    }
  });

  it("concurrent openOrReuse from two clients -> one session", async () => {
    const { sessions: _s, repo, info } = await setup("s3");
    const p1 = getPrisma(db.url);
    const p2 = getPrisma(db.url);
    extra.push(p1, p2);
    const s1 = new SessionService(deps({ prisma: p1 }));
    const s2 = new SessionService(deps({ prisma: p2 }));
    const [a, b] = await Promise.all([s1.openOrReuse(repo, info), s2.openOrReuse(repo, info)]);
    expect(a.session.id).toBe(b.session.id);
    expect(await db.prisma.session.count({ where: { repoId: repo.id, status: "open" } })).toBe(1);
  });

  it("requireOpen with none -> NO_OPEN_SESSION; with one touches it", async () => {
    const { sessions, repo, info } = await setup("s4");
    try {
      await sessions.requireOpen(repo, info);
      expect.unreachable();
    } catch (e) {
      expect((e as HarnessError).code).toBe("NO_OPEN_SESSION");
      expect((e as HarnessError).fix).toContain("harness_get_context");
    }
    const { session } = await sessions.openOrReuse(repo, info);
    const touched = await sessions.requireOpen(repo, info);
    expect(touched.id).toBe(session.id);
    expect(touched.lastSeenAt.getTime()).toBeGreaterThanOrEqual(session.lastSeenAt.getTime());
  });

  it("touchOpen returns null without a session and otherwise refreshes lastSeenAt and pid", async () => {
    const { repo, info } = await setup("s4t");
    let clock = new Date("2030-01-01T00:00:00Z");
    const sessions = new SessionService(deps({ now: () => clock, pid: 4242 }));
    expect(await sessions.touchOpen(repo, info)).toBeNull();
    const { session } = await sessions.openOrReuse(repo, info);
    clock = new Date("2030-01-01T00:01:00Z");
    const touched = await sessions.touchOpen(repo, info);
    expect(touched?.id).toBe(session.id);
    expect(touched!.lastSeenAt.toISOString()).toBe("2030-01-01T00:01:00.000Z");
    expect(touched!.pid).toBe(4242);
  });

  it("close refuses an already closed or abandoned session and keeps the first report", async () => {
    const { sessions, repo, info } = await setup("s7");
    const { session } = await sessions.openOrReuse(repo, info);
    const first = await sessions.close(session.id, {
      status: "clean", endCommit: info.headSha, summary: "first", notes: {}, handoffReport: { issues: [] },
    });
    expect(first.status).toBe("clean");
    expect(first.summary).toBe("first");
    expect(first.endedAt).not.toBeNull();
    const again = await sessions
      .close(session.id, {
        status: "unclean", endCommit: info.headSha, summary: "second", notes: {}, handoffReport: { issues: [{ check: "x" }] },
        forceReason: "r",
      })
      .catch((e: unknown) => e);
    expect(again).toBeInstanceOf(HarnessError);
    expect((again as HarnessError).code).toBe("INVALID_STATE");
    expect((again as HarnessError).fix).toContain("harness_get_context");
    const row = await db.prisma.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(row).toMatchObject({ status: "clean", summary: "first", forceReason: null, handoffReport: { issues: [] } });

    const { session: s2 } = await sessions.openOrReuse(repo, info);
    await db.prisma.session.update({ where: { id: s2.id }, data: { status: "abandoned", endedAt: new Date() } });
    expect(
      await codeOf(sessions.close(s2.id, { status: "clean", endCommit: info.headSha, summary: "late", notes: {}, handoffReport: {} })),
    ).toBe("INVALID_STATE");
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: s2.id } })).status).toBe("abandoned");
  });

  it("abandonForPid marks only that pid's sessions", async () => {
    const { repo, info } = await setup("s5");
    const other = new SessionService(deps({ pid: 987001 }));
    await other.openOrReuse(repo, info);
    const mine = new SessionService(deps());
    expect(await mine.abandonForPid(555555)).toBe(0);
    expect(await mine.abandonForPid(987001)).toBe(1);
    const row = await db.prisma.session.findFirst({ where: { repoId: repo.id } });
    expect(row?.status).toBe("abandoned");
    expect(row?.endedAt).not.toBeNull();
  });

  it("abandonIfOpen abandons an open session once and leaves closed ones alone", async () => {
    const { g, repos, repo, info } = await setup("s5b");
    const sessions = new SessionService(deps({ now: () => new Date("2030-02-01T00:00:00Z") }));
    const { session } = await sessions.openOrReuse(repo, info);
    expect(await sessions.abandonIfOpen(session.id)).toBe(true);
    const row = await db.prisma.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(row.status).toBe("abandoned");
    expect(row.endedAt?.toISOString()).toBe("2030-02-01T00:00:00.000Z");
    expect(await sessions.abandonIfOpen(session.id)).toBe(false);

    const wInfo = (await repos.require(testMachine, await g.worktree("s5b-closed"))).info;
    const { session: closed } = await sessions.openOrReuse(repo, wInfo);
    await sessions.close(closed.id, { status: "clean", endCommit: wInfo.headSha, summary: "s", notes: {}, handoffReport: {} });
    expect(await sessions.abandonIfOpen(closed.id)).toBe(false);
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: closed.id } })).status).toBe("clean");
    expect(await sessions.abandonIfOpen(randomUUID())).toBe(false);
  });

  it("sweepDead abandons dead other-pid sessions only", async () => {
    const { g, repo, info } = await setup("s6");
    const other = new SessionService(deps({ pid: 987002 }));
    await other.openOrReuse(repo, info);
    const mine = new SessionService(deps());
    expect(await mine.sweepDead(repo.id, () => true)).toBe(0);
    expect(await mine.sweepDead(repo.id, () => false)).toBe(1);

    // own pid is never swept
    const wt = await g.worktree("f2");
    const wInfo = (await new RepoService(deps()).require(testMachine, wt)).info;
    await mine.openOrReuse(repo, wInfo);
    expect(await mine.sweepDead(repo.id, () => false)).toBe(0);
  });

  it("sweepAllDead abandons dead other-pid open sessions in every repo; live pids, own pid and closed sessions stay", async () => {
    const a = await setup("sw-a");
    const b = await setup("sw-b");
    const deadA = new SessionService(deps({ pid: 987011 }));
    const aliveB = new SessionService(deps({ pid: 987012 }));
    const deadB = new SessionService(deps({ pid: 987013 }));
    await deadA.openOrReuse(a.repo, a.info);
    await aliveB.openOrReuse(b.repo, b.info);
    const wt = await b.g.worktree("sw-b2");
    const wInfo = (await new RepoService(deps()).require(testMachine, wt)).info;
    await deadB.openOrReuse(b.repo, wInfo);

    const mine = new SessionService(deps());
    const own = await mine.openOrReuse(a.repo, (await new RepoService(deps()).require(testMachine, await a.g.worktree("sw-a2"))).info);

    // Only this test's two dead pids are "dead": rows of other tests in the shared schema stay out of it.
    const isAlive = (pid: number) => pid !== 987011 && pid !== 987013;
    expect(await mine.sweepAllDead(isAlive)).toBe(2);
    const status = async (repoId: string, pid: number) =>
      (await db.prisma.session.findFirstOrThrow({ where: { repoId, pid } })).status;
    expect(await status(a.repo.id, 987011)).toBe("abandoned");
    expect(await status(b.repo.id, 987013)).toBe("abandoned");
    expect(await status(b.repo.id, 987012)).toBe("open");
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: own.session.id } })).status).toBe("open");
    expect(await mine.sweepAllDead(isAlive)).toBe(0);
  });
});

describe("recordEvent", () => {
  it("truncates a 10 KB input; closed DB does not throw", async () => {
    const g = await fixture();
    const repos = new RepoService(deps());
    await repos.init(testMachine, g.dir, { name: "e1", hardConstraints: [], checkCommands: [] });
    const { repo, info } = await repos.require(testMachine, g.dir);
    const { session } = await new SessionService(deps()).openOrReuse(repo, info);

    await recordEvent(db.prisma, session.id, { kind: "tool_call", name: "t", input: { big: "x".repeat(10_000) }, output: { ok: 1 }, ok: true, durationMs: 3 });
    const ev = await db.prisma.sessionEvent.findFirstOrThrow({ where: { sessionId: session.id } });
    const input = ev.input as { truncated: boolean; preview: string };
    expect(input.truncated).toBe(true);
    expect(input.preview.length).toBe(4096);
    expect(ev.output).toEqual({ ok: 1 });

    const dead = getPrisma("postgresql://harness:harness@127.0.0.1:1/harness");
    extra.push(dead);
    await expect(recordEvent(dead, session.id, { kind: "tool_call", name: "t", ok: true })).resolves.toBeUndefined();
  }, 30_000);
});
