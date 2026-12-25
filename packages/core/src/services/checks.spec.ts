import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Repo, Session } from "../generated/prisma/client.js";
import { inspectWorktree, type WorktreeInfo } from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import type { HandoffInput } from "../schemas/index.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import { ChecksService } from "./checks.js";
import { FeatureService } from "./features.js";
import { RepoService } from "./repos.js";
import { RunService } from "./runs.js";
import { SessionService } from "./sessions.js";

let db: TestDb;
const fixtures: GitFixture[] = [];

const PASS = { name: "ok", command: `node -e "process.exit(0)"`, exclusive: false };
const FAIL = { name: "bad", command: `node -e "process.exit(1)"`, exclusive: false };
const VERIFY = `node -e "require('fs').accessSync('done.txt')"`;

interface Env {
  git: GitFixture;
  repo: Repo;
  features: FeatureService;
  checks: ChecksService;
  main: { info: WorktreeInfo; session: Session };
  wt(branch: string, dirName: string): Promise<{ dir: string; info: WorktreeInfo; session: Session }>;
  setRepo(data: Record<string, unknown>): Promise<Repo>;
}

async function setup(opts: { ready?: boolean; checks?: unknown[] } = {}): Promise<Env> {
  const git = await createGitRepo();
  fixtures.push(git);
  const d: HarnessDeps = { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
  const repos = new RepoService(d);
  const sessions = new SessionService(d);
  const runs = new RunService(d, { values: async () => [] });
  const features = new FeatureService(d, runs, repos);
  const checks = new ChecksService(d, runs, features, repos, sessions);
  let repo = await repos.init(git.dir, { name: "r" } as never);
  repo = await db.prisma.repo.update({
    where: { id: repo.id },
    data: { status: opts.ready === false ? "initializing" : "ready", checkCommands: (opts.checks ?? [PASS]) as never },
  });
  const open = async (info: WorktreeInfo) => ({ info, session: (await sessions.openOrReuse(repo, info)).session });
  const main = await open(await inspectWorktree(git.dir));
  const env: Env = {
    git,
    repo,
    features,
    checks,
    main,
    setRepo: async (data) => {
      env.repo = await db.prisma.repo.update({ where: { id: repo.id }, data: data as never });
      return env.repo;
    },
    wt: async (branch, dirName) => {
      const dir = await git.worktree(branch, dirName);
      return { dir, ...(await open(await inspectWorktree(dir))) };
    },
  };
  return env;
}

async function addFeatures(env: Env, n: number) {
  for (let i = 1; i <= n; i++) {
    await env.features.upsert(env.repo, env.main.session, { key: `F0${i}`, behavior: `b${i}`, verification: VERIFY, state: "not_started" } as never);
  }
}

async function commitIn(env: Env, dir: string, files: Record<string, string>, msg: string) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  await env.git.git(["add", "-A"], dir);
  await env.git.git(["commit", "-m", msg], dir);
}

async function claimed(env: Env) {
  await addFeatures(env, 3);
  const w = await env.wt("feat/a", "wa");
  await env.features.claim(env.repo, w.info, w.session, "F01");
  return w;
}

const input = (over: Partial<HandoffInput> = {}): HandoffInput => ({
  summary: "did things",
  completed: ["a"],
  nextSteps: ["b"],
  knownIssues: [],
  force: false,
  ...over,
});

const names = (r: { issues: Array<{ check: string }> }) => r.issues.map((i) => i.check);

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

describe("ChecksService.quickReadiness", () => {
  it("lists what is missing without running commands", async () => {
    const env = await setup({ ready: false, checks: [] });
    const q = await env.checks.quickReadiness(env.repo);
    expect(q.ready).toBe(false);
    expect(q.missing.length).toBeGreaterThanOrEqual(2);
  }, 60_000);
});

describe("ChecksService.readiness", () => {
  it("fails with a tracked AGENTS.md, passes once removed and committed, and sets ready", async () => {
    const env = await setup({ ready: false });
    await addFeatures(env, 3);
    await commitIn(env, env.git.dir, { "AGENTS.md": "x" }, "add agents");
    const bad = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(bad.ready).toBe(false);
    expect(names(bad)).toContain("trace_files");
    const tf = bad.issues.find((i) => i.check === "trace_files")!;
    expect(tf.fix).toContain("git rm <file>");
    expect(tf.fix).toContain(".git/info/exclude");
    expect(tf.fix).toContain("Do not use `.gitignore`");
    expect((await db.prisma.repo.findUniqueOrThrow({ where: { id: env.repo.id } })).status).toBe("initializing");

    await env.git.git(["rm", "AGENTS.md"]);
    await env.git.git(["commit", "-m", "remove agents"]);
    const ok = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(ok.issues).toEqual([]);
    expect(ok.ready).toBe(true);
    expect(ok.runIds.length).toBe(1);
    expect((await db.prisma.repo.findUniqueOrThrow({ where: { id: env.repo.id } })).status).toBe("ready");
  }, 120_000);

  it("fails with fewer than 3 features", async () => {
    const env = await setup({ ready: false });
    await addFeatures(env, 2);
    const r = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(r.ready).toBe(false);
    expect(names(r)).toContain("features");
    expect(r.issues.find((i) => i.check === "features")!.fix).toContain("harness_upsert_feature");
  }, 60_000);

  it("reports a failing setup and skips the check commands", async () => {
    const env = await setup({ ready: false });
    await addFeatures(env, 3);
    await env.setRepo({ setupCommand: `node -e "process.exit(1)"` });
    const r = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(names(r)).toContain("setup");
    expect(r.runIds.length).toBe(1);
  }, 60_000);

  it("reports a setup that passed but changed the commit, and skips the check commands", async () => {
    const env = await setup({ ready: false });
    await addFeatures(env, 3);
    await env.setRepo({ setupCommand: "git commit --allow-empty -m x" });
    const r = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(names(r)).toEqual(["setup"]);
    expect(r.ready).toBe(false);
    expect(r.issues[0]!.error).toContain("changed the branch or commit");
    expect(r.runIds.length).toBe(1);
  }, 60_000);

  it("requires at least one check command", async () => {
    const env = await setup({ ready: false, checks: [] });
    await addFeatures(env, 3);
    const r = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(names(r)).toContain("checks");
    expect(r.issues.find((i) => i.check === "checks")!.fix).toContain("harness_update_config");
  }, 60_000);

  it("never downgrades an already-ready repo", async () => {
    const env = await setup();
    const r = await env.checks.readiness(env.repo, env.main.info, env.main.session);
    expect(r.ready).toBe(false);
    expect((await db.prisma.repo.findUniqueOrThrow({ where: { id: env.repo.id } })).status).toBe("ready");
  }, 60_000);
});

describe("ChecksService.handoff", () => {
  it("rejects an uncommitted file (clean_tree) and stays open", async () => {
    const env = await setup();
    const w = await claimed(env);
    writeFileSync(path.join(w.dir, "wip.txt"), "x");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(r.clean).toBe(false);
    expect(r.closed).toBe(false);
    expect(names(r)).toContain("clean_tree");
    expect(r.issues.find((i) => i.check === "clean_tree")!.fix).toContain(".git/info/exclude");
    expect(r.session.status).toBe("open");
  }, 60_000);

  it("flags a committed console.log (debug)", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "a.ts": "console.log(1)\n" }, "add a");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toContain("debug");
    expect(r.closed).toBe(false);
  }, 60_000);

  it("honours debugPatterns set through updateConfig", async () => {
    const env = await setup();
    const w = await claimed(env);
    const repos = new RepoService({ prisma: db.prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() });
    env.repo = await repos.updateConfig(env.repo, { debugPatterns: [{ pattern: "\\bbreakpoint\\(", extensions: ["py"] }] });
    await commitIn(env, w.dir, { "a.py": "breakpoint()\n", "b.ts": "// TODO: legit, tracked in the issue tracker\n" }, "add");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toEqual(["debug"]);
    expect(r.issues[0]!.error).toContain("a.py");
    expect(r.issues[0]!.error).not.toContain("b.ts");
  }, 60_000);

  it("falls back to the default guards when stored overrides are empty or invalid", async () => {
    const env = await setup();
    const w = await claimed(env);
    await env.setRepo({ debugPatterns: [{ pattern: "console.log(" }], traceGuard: { files: [], commits: ["[x"] } });
    await commitIn(env, w.dir, { "a.ts": "console.log(1)\n", "AGENTS.md": "x" }, "add\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r).sort()).toEqual(["debug", "trace_commits", "trace_files"]);
    expect(r.issues.find((i) => i.check === "debug")!.error).toContain("a.ts");
  }, 60_000);

  it("flags a Co-Authored-By trace commit (trace_commits)", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "b.txt": "b" }, "add b\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toContain("trace_commits");
    const fix = r.issues.find((i) => i.check === "trace_commits")!.fix;
    expect(fix).toContain(`git reset --soft ${w.session.startCommit}`);
    expect(fix).not.toContain("rebase -i");
  }, 60_000);

  it("requires a pauseNote for an active claim and saves it when given", async () => {
    const env = await setup();
    const w = await claimed(env);
    const no = await env.checks.handoff(env.repo, w.info, w.session, input());
    expect(names(no)).toContain("claim");
    expect(no.closed).toBe(false);

    const yes = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "resume at step 2" }));
    expect(names(yes)).not.toContain("claim");
    const f = await db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: env.repo.id, key: "F01" } } });
    expect(f.pauseNote).toBe("resume at step 2");
    expect(yes.closed).toBe(true);
    expect(yes.session.status).toBe("clean");
  }, 60_000);

  it("reports a failing check command (checks)", async () => {
    const env = await setup({ checks: [FAIL] });
    const w = await claimed(env);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toContain("checks");
    expect(r.closed).toBe(false);
    const runs = await db.prisma.verificationRun.findMany({ where: { repoId: env.repo.id, kind: "check" } });
    expect(runs).toHaveLength(1);
    expect(r.issues[0]?.why).toContain("exit 1");
  }, 60_000);

  it("reports a check that passed but changed the commit (checks)", async () => {
    const env = await setup({ checks: [{ name: "commits", command: "git commit --allow-empty -m x", exclusive: false }] });
    const w = await claimed(env);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toEqual(["checks"]);
    expect(r.closed).toBe(false);
    expect(r.issues[0]!.error).toContain('Check "commits"');
    expect(r.issues[0]!.error).toContain("changed the branch or commit");
  }, 60_000);

  it("closes unclean when forced with a reason", async () => {
    const env = await setup({ checks: [FAIL] });
    const w = await claimed(env);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ force: true, reason: "out of context" }));
    expect(r.clean).toBe(false);
    expect(r.closed).toBe(true);
    expect(r.session.status).toBe("unclean");
    expect(r.session.forceReason).toBe("out of context");
    expect(r.session.endCommit).toMatch(/^[0-9a-f]{40}$/);
  }, 60_000);

  it("closes clean when everything is clear", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "ok.txt": "fine" }, "add ok");
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p", testStatus: "green" }));
    expect(r.issues).toEqual([]);
    expect(r.clean).toBe(true);
    expect(r.closed).toBe(true);
    expect(r.session.status).toBe("clean");
    expect(r.session.summary).toBe("did things");
    const ev = await db.prisma.sessionEvent.findMany({ where: { sessionId: w.session.id, kind: "state_change" } });
    expect(ev.map((e) => e.name)).toContain("handoff: clean");
  }, 60_000);

  it("skips the check commands for an orchestrator session (no claim, no commits)", async () => {
    const env = await setup({ checks: [FAIL] });
    const r = await env.checks.handoff(env.repo, env.main.info, env.main.session, input());
    expect(r.issues).toEqual([]);
    expect(r.closed).toBe(true);
    const runs = await db.prisma.verificationRun.findMany({ where: { repoId: env.repo.id, kind: "check" } });
    expect(runs).toHaveLength(0);
  }, 60_000);

  it("does not blame the worker for main's commits merged into the branch", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "mine.txt": "fine" }, "worker change");
    await commitIn(
      env,
      env.git.dir,
      { "user.ts": "console.log('user')\n// TODO later\n" },
      "user work\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
    );
    await env.git.git(["merge", "--no-edit", "main"], w.dir);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(r.issues).toEqual([]);
    expect(r.clean).toBe(true);
  }, 60_000);

  it("scans the worker's own merge commit, and bases the squash recipe on the merge-base with main", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "mine.txt": "fine" }, "worker change");
    await commitIn(env, env.git.dir, { "user.txt": "u" }, "user work");
    await env.git.git(["merge", "-m", "merge main\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "main"], w.dir);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toEqual(["trace_commits"]);
    const base = await env.git.git(["merge-base", "HEAD", "main"], w.dir);
    expect(base.trim()).not.toBe(w.session.startCommit);
    expect(r.issues[0]!.fix).toContain(`git reset --soft ${base.trim()}`);
  }, 60_000);

  it("after a rebase onto main, flags only the worker's own lines and commits", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "w.ts": "console.log('worker')\n" }, "worker change");
    await commitIn(
      env,
      env.git.dir,
      { "user.ts": "console.log('user')\n" },
      "user work\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
    );
    await env.git.git(["rebase", "main"], w.dir);
    const r = await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "p" }));
    expect(names(r)).toEqual(["debug"]);
    expect(r.issues[0]!.error).toContain("w.ts");
    expect(r.issues[0]!.error).not.toContain("user.ts");
  }, 60_000);

  it("an orchestrator handoff in the main checkout ignores a nested Claude Code worktree", async () => {
    const env = await setup();
    await env.git.worktree("feat/w1", path.join(env.git.dir, ".claude", "worktrees", "w1"));
    const r = await env.checks.handoff(env.repo, env.main.info, env.main.session, input());
    expect(r.issues).toEqual([]);
    expect(r.clean).toBe(true);
  }, 60_000);

  it("re-reads the held tasks after the check commands", async () => {
    const env = await setup();
    const w = await claimed(env);
    await commitIn(env, w.dir, { "ok.txt": "fine" }, "add ok");
    const runs = (env.checks as unknown as { runs: RunService }).runs;
    const original = runs.runToCompletion.bind(runs);
    runs.runToCompletion = async (req) => {
      const run = await original(req);
      // A verify that was in flight finishes while the checks run and promotes the task.
      await db.prisma.feature.updateMany({ where: { repoId: env.repo.id, key: "F01" }, data: { state: "passing" } });
      return run;
    };
    const r = await env.checks.handoff(env.repo, w.info, w.session, input());
    expect(names(r)).not.toContain("claim");
    expect(r.clean).toBe(true);
  }, 60_000);

  it("does not write the pauseNote onto a task that is no longer active in this worktree", async () => {
    const env = await setup();
    const w = await claimed(env);
    const stale = await env.features.list(env.repo.id);
    // The task was promoted after the handoff read it: the snapshot still says active.
    await db.prisma.feature.updateMany({ where: { repoId: env.repo.id, key: "F01" }, data: { state: "passing" } });
    env.features.list = async () => stale;
    await env.checks.handoff(env.repo, w.info, w.session, input({ pauseNote: "late note" }));
    const f = await db.prisma.feature.findUniqueOrThrow({ where: { repoId_key: { repoId: env.repo.id, key: "F01" } } });
    expect(f.state).toBe("passing");
    expect(f.pauseNote).toBeNull();
  }, 60_000);

  it("does not throw when startCommit no longer exists", async () => {
    const env = await setup();
    await db.prisma.session.update({ where: { id: env.main.session.id }, data: { startCommit: "0".repeat(40) } });
    const s = await db.prisma.session.findUniqueOrThrow({ where: { id: env.main.session.id } });
    const r = await env.checks.handoff(env.repo, env.main.info, s, input());
    expect(names(r)).toEqual(expect.arrayContaining(["debug", "trace_commits"]));
    expect(r.closed).toBe(false);
  }, 60_000);
});
