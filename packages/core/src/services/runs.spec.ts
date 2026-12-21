import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import type { Repo, VerificationRun } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "../testing/index.js";
import { RunService } from "./runs.js";

let db: TestDb;
const fixtures: GitFixture[] = [];
const PID = process.pid;

function deps(): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: PID, maxParallelRuns: 2, now: () => new Date() };
}
async function newRepo(): Promise<{ repo: Repo; git: GitFixture }> {
  const git = await createGitRepo();
  fixtures.push(git);
  const repo = await db.prisma.repo.create({
    data: { rootCommit: randomUUID(), name: "r", localPath: git.dir },
  });
  return { repo, git };
}
const ok = `node -e "process.stdout.write('hello')"`;

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

describe("RunService", () => {
  it("runs a passing command and records git state", async () => {
    const { repo, git } = await newRepo();
    const svc = new RunService(deps());
    const run = await svc.runToCompletion({
      repo, sessionId: null, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
    });
    expect(run.status).toBe("passed");
    expect(run.exitCode).toBe(0);
    expect(run.commitSha).toBe((await git.git(["rev-parse", "HEAD"])).trim());
    expect(run.dirty).toBe(false);
    expect(run.pid).toBe(PID);
    const view = await svc.get(run.id);
    expect(view.tail).toContain("hello");
  }, 60_000);

  it("marks failed and timed_out", async () => {
    const { repo, git } = await newRepo();
    const svc = new RunService(deps());
    const base = { repo, sessionId: null, worktreePath: git.dir, kind: "check" as const, exclusive: false };
    const f = await svc.runToCompletion({ ...base, command: `node -e "process.exit(3)"`, timeoutSec: 30 });
    expect(f.status).toBe("failed");
    expect(f.exitCode).toBe(3);
    const t = await svc.runToCompletion({ ...base, command: `node -e "setTimeout(()=>{},30000)"`, timeoutSec: 1 });
    expect(t.status).toBe("timed_out");
  }, 60_000);

  it("records dirty when there are uncommitted files", async () => {
    const { repo, git } = await newRepo();
    await fs.writeFile(path.join(git.dir, "untracked.txt"), "x");
    const run = await new RunService(deps()).runToCompletion({
      repo, sessionId: null, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
    });
    expect(run.dirty).toBe(true);
  }, 60_000);

  it("wait returns running for a long command, later get returns passed", async () => {
    const { repo, git } = await newRepo();
    const svc = new RunService(deps());
    const id = await svc.start({
      repo, sessionId: null, worktreePath: git.dir, kind: "setup",
      command: `node -e "setTimeout(()=>{},3000)"`, timeoutSec: 30, exclusive: false,
    });
    const early = await svc.wait(id, 1);
    expect(["running", "queued"]).toContain(early.status);
    const done = await svc.wait(id, 20);
    expect(done.status).toBe("passed");
    expect((await svc.get(id)).status).toBe("passed");
  }, 60_000);

  it("wait polls rows owned by another service instance", async () => {
    const { repo, git } = await newRepo();
    const a = new RunService(deps());
    const b = new RunService(deps());
    const id = await a.start({
      repo, sessionId: null, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
    });
    const view = await b.wait(id, 20);
    expect(view.status).toBe("passed");
  }, 60_000);

  it("onFinished completes before wait returns a terminal status; run event recorded", async () => {
    const { repo, git } = await newRepo();
    const session = await db.prisma.session.create({
      data: {
        repoId: repo.id, worktreePath: git.dir, branch: "main", startCommit: "x", pid: PID,
        lastSeenAt: new Date(), startedAt: new Date(),
      },
    });
    const svc = new RunService(deps());
    let finished: VerificationRun | null = null;
    const id = await svc.start({
      repo, sessionId: session.id, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
      onFinished: async (r) => {
        await new Promise((r2) => setTimeout(r2, 300));
        finished = r;
      },
    });
    const view = await svc.wait(id, 20);
    expect(view.status).toBe("passed");
    expect(finished).not.toBeNull();
    expect(finished!.status).toBe("passed");
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: session.id, kind: "run" } });
    expect(events).toHaveLength(1);
    expect(events[0]!.ok).toBe(true);
  }, 60_000);

  it("a throwing onFinished does not break the run", async () => {
    const { repo, git } = await newRepo();
    const svc = new RunService(deps());
    const id = await svc.start({
      repo, sessionId: null, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
      onFinished: async () => {
        throw new Error("boom");
      },
    });
    expect((await svc.wait(id, 20)).status).toBe("passed");
  }, 60_000);

  it("get throws NOT_FOUND", async () => {
    const svc = new RunService(deps());
    await expect(svc.get("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(svc.get("nope")).rejects.toBeInstanceOf(HarnessError);
  });

  it("sweepOrphans marks dead foreign rows as error and leaves own rows", async () => {
    const { repo, git } = await newRepo();
    const row = (pid: number) =>
      db.prisma.verificationRun.create({
        data: {
          repoId: repo.id, kind: "check", status: "running", command: "x", cwd: git.dir, exclusive: false,
          pid, branch: "main", commitSha: "abc", dirty: false, queuedAt: new Date(),
        },
      });
    const foreign = await row(999999);
    const own = await row(PID);
    const n = await new RunService(deps()).sweepOrphans(() => false);
    expect(n).toBeGreaterThanOrEqual(1);
    const f = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(f.status).toBe("error");
    expect(f.finishedAt).not.toBeNull();
    expect(f.stderrTail).toContain("999999");
    expect((await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: own.id } })).status).toBe("running");
  });

  it("timeoutFor defaults to 600", () => {
    expect(RunService.timeoutFor({})).toBe(600);
    expect(RunService.timeoutFor({ timeoutSec: null })).toBe(600);
    expect(RunService.timeoutFor({ timeoutSec: 42 })).toBe(42);
  });
});
