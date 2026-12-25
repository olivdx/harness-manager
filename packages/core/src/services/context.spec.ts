import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_TRACE_RULES, OPERATING_RULES, UNMANAGED_RULES } from "../domain/operating-rules.js";
import type { HarnessError } from "../errors.js";
import { getPrisma } from "../db/client.js";
import { createHarness, type Harness } from "../harness.js";
import { headOf } from "../git/inspect.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import type { ManagedContext } from "./context.js";

let db: TestDb;
const fixtures: GitFixture[] = [];
const VERIFY = `node -e "process.exit(0)"`;

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

async function setup(n = 3) {
  const git = await createGitRepo();
  fixtures.push(git);
  const h = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  let repo = await h.repos.init(h.localMachine, git.dir, { name: "r" } as never);
  repo = await db.prisma.repo.update({ where: { id: repo.id }, data: { status: "ready" } });
  const { info, session } = await (async () => {
    const r = await h.repos.require(h.localMachine, git.dir);
    return { info: r.info, session: (await h.sessions.openOrReuse(repo, r.info)).session };
  })();
  for (let i = 1; i <= n; i++) {
    await h.features.upsert(repo, session, { key: `F0${i}`, behavior: `b${i}`, verification: VERIFY, state: "not_started" } as never);
  }
  return { git, h, repo, info, session };
}

const managed = (c: unknown) => c as ManagedContext;

describe("ContextService.getContext", () => {
  it("reports an unregistered repo as unmanaged", async () => {
    const git = await createGitRepo();
    fixtures.push(git);
    const h = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    const ctx = await h.context.getContext(h.localMachine, git.dir);
    expect(ctx).toEqual({ managed: false, relinkSuggested: false, rules: UNMANAGED_RULES, skills: [], skillSources: [], secrets: [] });
    // Spec §12.3: the no-trace rules reach agents in every repo, registered or not.
    if (ctx.managed) throw new Error("unexpected");
    expect(ctx.rules).toContain(NO_TRACE_RULES);
    expect(ctx.rules).toContain("AGENTS.md");
    expect(ctx.rules).toContain("Co-authored-by");
  }, 60_000);

  it("lists readable secrets by name and description only, registered or not", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hm-context-"));
    const git = await createGitRepo();
    fixtures.push(git);
    try {
      const old = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(dir, "old.key") });
      await old.secrets.create({ name: "UNREADABLE", value: "made-up-token-456" });
      const h = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(dir, "secret.key") });
      await h.secrets.create({ name: "JIRA_TOKEN", description: "Jira", value: "made-up-token-123" });

      const secrets = [{ name: "JIRA_TOKEN", description: "Jira" }];
      expect(await h.context.getContext(h.localMachine, git.dir)).toMatchObject({ managed: false, secrets });
      await h.repos.init(h.localMachine, git.dir, { name: "r" } as never);
      const ctx = await h.context.getContext(h.localMachine, git.dir);
      expect(ctx.managed).toBe(true);
      expect(ctx.secrets).toEqual(secrets);
    } finally {
      await db.prisma.secret.deleteMany();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("still opens, without secrets, when the key file cannot be read", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hm-context-"));
    const git = await createGitRepo();
    fixtures.push(git);
    try {
      const good = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(dir, "secret.key") });
      await good.secrets.create({ name: "JIRA_TOKEN", value: "made-up-token-123" });
      const h = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: dir });
      expect(await h.context.getContext(h.localMachine, git.dir)).toMatchObject({ managed: false, secrets: [] });
      h.secrets.list = async () => {
        throw new Error("query failed");
      };
      expect(await h.context.getContext(h.localMachine, git.dir)).toMatchObject({ managed: false, secrets: [] });
      await h.repos.init(h.localMachine, git.dir, { name: "r" } as never);
      expect(await h.context.getContext(h.localMachine, git.dir)).toMatchObject({ managed: true, secrets: [] });
    } finally {
      await db.prisma.secret.deleteMany();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("recovers a worktree whose MCP process died: abandons it, errors its run, reopens and warns", async () => {
    const { git, h, repo } = await setup();
    const wa = await git.worktree("feat/a", "wa");
    const ra = await h.repos.require(h.localMachine, wa);
    // Left behind by a process that died. 999999 is never a live pid on Windows (pids are multiples of 4).
    const dead = createHarness({ prisma: db.prisma, databaseUrl: db.url, pid: 999999 });
    const ghost = (await dead.sessions.openOrReuse(repo, ra.info)).session;
    await dead.features.claim(repo, ra.info, ghost, "F01");
    await db.prisma.feature.updateMany({ where: { repoId: repo.id, key: "F01" }, data: { pauseNote: "tests half written", description: "- [ ] Step 1" } });
    const run = await db.prisma.verificationRun.create({
      data: {
        machineId: "local", repoId: repo.id, sessionId: ghost.id, kind: "feature", status: "running", command: VERIFY,
        cwd: ra.info.worktreePath, pid: 999999, branch: "feat/a", commitSha: ra.info.headSha, dirty: false,
      },
    });

    const ctx = managed(await h.context.getContext(h.localMachine, wa));
    expect((await db.prisma.session.findUniqueOrThrow({ where: { id: ghost.id } })).status).toBe("abandoned");
    const r = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(r.status).toBe("error");
    expect(r.stderrTail).toContain("999999");
    expect(ctx.session.id).not.toBe(ghost.id);
    expect(ctx.session.reused).toBe(false);
    expect(ctx.claim).toMatchObject({ key: "F01", description: "- [ ] Step 1", state: "active", pauseNote: "tests half written" });
    expect(ctx.previousSession).toMatchObject({ status: "abandoned" });
    expect(ctx.warnings).toContain(
      "Claim F01 was inherited from an abandoned session. Read its pauseNote, then verify it or release it.",
    );
  }, 120_000);

  it("includes rules only when the session was just opened", async () => {
    const git = await createGitRepo();
    fixtures.push(git);
    const h = createHarness({ prisma: db.prisma, databaseUrl: db.url });
    await h.repos.init(h.localMachine, git.dir, { name: "r" } as never);
    const first = managed(await h.context.getContext(h.localMachine, git.dir));
    expect(first.managed).toBe(true);
    expect(first.rules).toBe(OPERATING_RULES);
    expect(first.session.reused).toBe(false);
    expect(first.previousSession).toBeNull();
    const second = managed(await h.context.getContext(h.localMachine, git.dir));
    expect("rules" in second).toBe(false);
    expect(second.session.reused).toBe(true);
    expect(second.done).toBe(false); // no features
    expect(Object.keys(second.queue).sort()).toEqual(["active", "blocked", "merged", "not_started", "passing"]);
  }, 60_000);

  it("shows another worktree's claim in activeElsewhere with claim null", async () => {
    const { git, h, repo } = await setup();
    const wa = await git.worktree("feat/a", "wa");
    const wb = await git.worktree("feat/b", "wb");
    const ra = await h.repos.require(h.localMachine, wa);
    const sa = (await h.sessions.openOrReuse(repo, ra.info)).session;
    await h.features.claim(repo, ra.info, sa, "F01");

    const a = managed(await h.context.getContext(h.localMachine, wa));
    expect(a.claim?.key).toBe("F01");
    expect(a.activeElsewhere).toEqual([]);

    const b = managed(await h.context.getContext(h.localMachine, wb));
    expect(b.claim).toBeNull();
    expect(b.activeElsewhere.map((x) => x.key)).toEqual(["F01"]);
    expect(b.activeElsewhere[0]).toMatchObject({ worktreePath: ra.info.worktreePath, branch: "feat/a", state: "active" });
    expect(b.queue.active).toBe(1);
    expect(b.nextReady.map((x) => x.key)).toEqual(["F02", "F03"]);
  }, 120_000);

  it("computes done and lists passing features under readyToMerge", async () => {
    const { git, h, repo, info } = await setup();
    const wa = await git.worktree("feat/a", "wa");
    const ra = await h.repos.require(h.localMachine, wa);
    const sa = (await h.sessions.openOrReuse(repo, ra.info)).session;
    await h.features.claim(repo, ra.info, sa, "F01");

    expect(managed(await h.context.getContext(h.localMachine, git.dir)).done).toBe(false);

    await writeFile(path.join(wa, "work.txt"), "x");
    await git.git(["add", "-A"], wa);
    await git.git(["commit", "-m", "work"], wa);
    const sha = await headOf(wa);
    const run = await db.prisma.verificationRun.create({
      data: { machineId: "local", repoId: repo.id, kind: "feature", status: "passed", command: VERIFY, cwd: wa, branch: "feat/a", commitSha: sha, dirty: false, diffStat: { files: 1 } },
    });
    const f1 = await db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: repo.id, key: "F01" } } });
    await db.prisma.feature.update({ where: { id: f1.id }, data: { state: "passing", passedRunId: run.id } });

    const ctx = managed(await h.context.getContext(h.localMachine, git.dir));
    expect(ctx.readyToMerge).toEqual([{ key: "F01", branch: "feat/a", commitSha: sha, diffStat: { files: 1 } }]);
    expect(ctx.done).toBe(false);

    await db.prisma.feature.updateMany({
      where: { repoId: repo.id, key: { in: ["F02", "F03"] } },
      data: { state: "merged" },
    });
    await db.prisma.feature.update({
      where: { id: f1.id },
      data: { claimWorktree: null, claimBranch: null },
    });
    expect(managed(await h.context.getContext(h.localMachine, info.worktreePath)).done).toBe(true);
  }, 120_000);

  it("does not auto-merge a pass with no changes vs main, warns about it, and lets other claims proceed", async () => {
    const { git, h, repo } = await setup();
    const wa = await git.worktree("feat/a", "wa");
    const ra = await h.repos.require(h.localMachine, wa);
    const sa = (await h.sessions.openOrReuse(repo, ra.info)).session;
    await h.features.claim(repo, ra.info, sa, "F01");
    const res = await h.features.verify(repo, ra.info, sa, "F01", 60);
    expect(res.feature.state).toBe("passing");
    const run = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: res.run.id } });
    expect(run.mergeBase).toBe(run.commitSha);

    const ctx = managed(await h.context.getContext(h.localMachine, git.dir));
    const f1 = await db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: repo.id, key: "F01" } } });
    expect(f1.state).toBe("passing");
    expect(ctx.readyToMerge.map((r) => r.key)).toEqual(["F01"]);
    expect(ctx.warnings).toContain(
      "F01 passed with no changes vs main: the verification may not test the behaviour. Review it, then harness_mark_merged or harness_reopen_feature.",
    );

    const wb = await git.worktree("feat/b", "wb");
    const rb = await h.repos.require(h.localMachine, wb);
    const sb = (await h.sessions.openOrReuse(repo, rb.info)).session;
    expect((await h.features.claim(repo, rb.info, sb, "F02")).state).toBe("active");
  }, 120_000);

  it("warns about stale or regressed only for passing tasks, and lists only claimed tasks elsewhere", async () => {
    const { git, h, repo, session } = await setup();
    await db.prisma.feature.updateMany({
      where: { repoId: repo.id, key: "F02" },
      data: { state: "merged", stale: true, regressed: true },
    });
    await h.features.upsert(repo, session, {
      key: "F04", behavior: "b4", verification: VERIFY, state: "blocked", blockedReason: "waiting for a key",
    } as never);
    const ctx = managed(await h.context.getContext(h.localMachine, git.dir));
    expect(ctx.warnings.filter((w) => w.startsWith("F02"))).toEqual([]);
    expect(ctx.activeElsewhere).toEqual([]);
    expect(ctx.queue.blocked).toBe(1);
  }, 60_000);

  it("warns about a previous unclean session", async () => {
    const { git, h, repo } = await setup();
    const wa = await git.worktree("feat/a", "wa");
    const ra = await h.repos.require(h.localMachine, wa);
    const sa = (await h.sessions.openOrReuse(repo, ra.info)).session;
    await h.sessions.close(sa.id, {
      status: "unclean",
      endCommit: ra.info.headSha,
      summary: "x",
      notes: { completed: [], nextSteps: ["commit wip.txt"], knownIssues: [], testStatus: null },
      handoffReport: { issues: [{ check: "clean_tree", error: "e", why: "w", fix: "f" }], runIds: [] },
      forceReason: "out of context",
    });
    const ctx = managed(await h.context.getContext(h.localMachine, wa));
    expect(ctx.session.reused).toBe(false);
    expect(ctx.warnings.some((w) => w.includes("unclean") && w.includes("clean_tree") && w.includes("previousSession"))).toBe(true);
    expect(ctx.previousSession).toEqual({
      status: "unclean",
      summary: "x",
      forceReason: "out of context",
      nextSteps: ["commit wip.txt"],
      issues: [{ check: "clean_tree", error: "e", why: "w", fix: "f" }],
    });
  }, 120_000);

  it("harness.shutdown stops the runs this process is executing", async () => {
    const { git, h, repo } = await setup();
    const id = await h.runs.start({
      repo, sessionId: null, machine: h.localMachine, worktreePath: git.dir, kind: "check",
      command: `node -e "setTimeout(()=>{},60000)"`, timeoutSec: 120, exclusive: false,
    });
    await h.shutdown();
    expect((await h.runs.get(id)).status).toBe("error");
  }, 60_000);

  it("rejects with DB_UNAVAILABLE and the credentials FIX when the password is wrong", async () => {
    const git = await createGitRepo();
    fixtures.push(git);
    const u = new URL(db.url);
    u.password = "definitely-wrong";
    const url = u.toString();
    const prisma = getPrisma(url);
    try {
      const h = createHarness({ prisma, databaseUrl: url });
      const err = (await h.context.getContext(h.localMachine, git.dir).catch((e: unknown) => e)) as HarnessError;
      expect(err.code).toBe("DB_UNAVAILABLE");
      expect(err.fix).toContain("HARNESS_DATABASE_URL");
      expect(err.why).not.toContain("definitely-wrong");
    } finally {
      await prisma.$disconnect();
    }
  }, 60_000);

  it("rejects with DB_UNAVAILABLE when the database is unreachable", async () => {
    const git = await createGitRepo();
    fixtures.push(git);
    const url = "postgresql://harness:secret@127.0.0.1:1/harness";
    const prisma = getPrisma(url);
    try {
      const h: Harness = createHarness({ prisma, databaseUrl: url });
      const err = (await h.context.getContext(h.localMachine, git.dir).catch((e: unknown) => e)) as HarnessError;
      expect(err.code).toBe("DB_UNAVAILABLE");
      expect(err.fix).toContain("docker compose up -d harness-postgres");
      expect(err.why).toContain("***");
      expect(err.why).not.toContain("secret");
    } finally {
      await prisma.$disconnect();
    }
  }, 60_000);
});
