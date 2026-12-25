import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HarnessError } from "../errors.js";
import type { Repo, VerificationRun } from "../generated/prisma/client.js";
import { createHarness, type HarnessDeps } from "../harness.js";
import type { Machine } from "../machine/index.js";
import { createGitRepo, createTestDb, testMachine, type GitFixture, type TestDb } from "../testing/index.js";
import { RunService } from "./runs.js";

let db: TestDb;
const fixtures: GitFixture[] = [];
const PID = process.pid;

function deps(): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: PID, now: () => new Date() };
}
const noSecrets = { values: async () => [] };
function service(secrets: ConstructorParameters<typeof RunService>[1] = noSecrets): RunService {
  return new RunService(deps(), secrets);
}
async function newRepo(): Promise<{ repo: Repo; git: GitFixture }> {
  const git = await createGitRepo();
  fixtures.push(git);
  const repo = await db.prisma.repo.create({
    data: { projectKey: randomUUID(), rootCommit: randomUUID(), name: "r" },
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
    const svc = service();
    const run = await svc.runToCompletion({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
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
    const svc = service();
    const base = { repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check" as const, exclusive: false };
    const f = await svc.runToCompletion({ ...base, command: `node -e "process.exit(3)"`, timeoutSec: 30 });
    expect(f.status).toBe("failed");
    expect(f.exitCode).toBe(3);
    const t = await svc.runToCompletion({ ...base, command: `node -e "setTimeout(()=>{},30000)"`, timeoutSec: 1 });
    expect(t.status).toBe("timed_out");
  }, 60_000);

  it("records dirty when there are uncommitted files", async () => {
    const { repo, git } = await newRepo();
    await fs.writeFile(path.join(git.dir, "untracked.txt"), "x");
    const run = await service().runToCompletion({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
    });
    expect(run.dirty).toBe(true);
  }, 60_000);

  describe("headMoved", () => {
    const NOTE = "harness: the branch or commit changed while this ran, so the result does not count";
    const runIn = async (command: string, prepare?: (git: GitFixture) => Promise<unknown>) => {
      const { repo, git } = await newRepo();
      await prepare?.(git);
      return service().runToCompletion({
        repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check", command, timeoutSec: 30, exclusive: false,
      });
    };

    it("is set, with a note after the command's own stderr, when the commit changed; the status stays", async () => {
      const run = await runIn(`git commit -q --allow-empty -m x && node -e "process.stderr.write('oops'); process.exitCode = 3"`);
      expect(run).toMatchObject({ status: "failed", exitCode: 3, headMoved: true, stderrTail: `oops\n${NOTE}` });
    }, 60_000);

    it("is set when only the branch changed", async () => {
      const run = await runIn("git switch -q -c other");
      expect(run).toMatchObject({ status: "passed", branch: "main", headMoved: true });
      expect(run.stderrTail).toContain(NOTE);
    }, 60_000);

    it("is set when the branch and commit cannot be read any more", async () => {
      const run = await runIn(`node -e "require('fs').renameSync('.git', 'gone')"`);
      expect(run).toMatchObject({ status: "passed", headMoved: true, stderrTail: NOTE });
    }, 60_000);

    it("is not set on a detached HEAD that stayed where it was", async () => {
      const run = await runIn(ok, (git) => git.git(["switch", "--detach"]));
      expect(run).toMatchObject({ status: "passed", branch: "HEAD", headMoved: false, stderrTail: "" });
    }, 60_000);
  });

  describe("when the connection to its machine closes", () => {
    const LOST = "harness: the connection to laptop was lost";
    const runOn = async (ops: Partial<Machine["ops"]>, opts: { max?: number; command?: string } = {}) => {
      const { repo, git } = await newRepo();
      const connection = new AbortController();
      const machine: Machine = {
        ...testMachine,
        name: "laptop",
        maxParallelRuns: opts.max ?? 2,
        closed: connection.signal,
        ops: { ...testMachine.ops, ...ops },
      };
      const svc = service();
      const start = () =>
        svc.start({
          repo, sessionId: null, machine, worktreePath: git.dir, kind: "check",
          command: opts.command ?? ok, timeoutSec: 30, exclusive: false,
        });
      return { svc, connection, start };
    };
    const row = (id: string) => db.prisma.verificationRun.findUniqueOrThrow({ where: { id } });

    it("a running and a queued run end as error", async () => {
      const { svc, connection, start } = await runOn({}, { command: `node -e "setTimeout(()=>{},30000)"` });
      const [running, queued] = [await start(), await start()];
      await vi.waitFor(async () => expect([(await svc.get(running)).status, (await svc.get(queued)).status].sort()).toEqual(["queued", "running"]), 10_000);
      connection.abort();
      await svc.wait(running, 10);
      await svc.wait(queued, 10);
      for (const id of [running, queued]) expect(await row(id)).toMatchObject({ status: "error", stderrTail: LOST });
    }, 60_000);

    it("a run started on a closed connection ends as error", async () => {
      const { svc, connection, start } = await runOn({});
      connection.abort();
      const id = await start();
      await svc.wait(id, 10);
      expect(await row(id)).toMatchObject({ status: "error", stderrTail: LOST });
    }, 60_000);

    it("a command that passed does not count when the machine is lost before the commit is read again", async () => {
      let done = false;
      const { svc, connection, start } = await runOn({
        exec: async (req, signal) => {
          const r = await testMachine.ops.exec(req, signal);
          done = true;
          return r;
        },
        headOf: async (cwd) => {
          if (!done) return testMachine.ops.headOf(cwd);
          connection.abort();
          throw new Error("gone");
        },
      });
      const id = await start();
      await svc.wait(id, 10);
      expect(await row(id)).toMatchObject({ status: "error", headMoved: false, stderrTail: LOST });
    }, 60_000);
  });

  it("wait returns running for a long command, later get returns passed", async () => {
    const { repo, git } = await newRepo();
    const svc = service();
    const id = await svc.start({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "setup",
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
    const a = service();
    const b = service();
    const id = await a.start({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
    });
    const view = await b.wait(id, 20);
    expect(view.status).toBe("passed");
  }, 60_000);

  it("onFinished completes before wait returns a terminal status; run event recorded", async () => {
    const { repo, git } = await newRepo();
    const session = await db.prisma.session.create({
      data: {
        machineId: "local", repoId: repo.id, worktreePath: git.dir, branch: "main", startCommit: "x", pid: PID,
        lastSeenAt: new Date(), startedAt: new Date(),
      },
    });
    const svc = service();
    let finished: VerificationRun | null = null;
    const id = await svc.start({
      repo, sessionId: session.id, machine: testMachine, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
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
    const svc = service();
    const id = await svc.start({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check", command: ok, timeoutSec: 30, exclusive: false,
      onFinished: async () => {
        throw new Error("boom");
      },
    });
    expect((await svc.wait(id, 20)).status).toBe("passed");
  }, 60_000);

  it("get throws NOT_FOUND", async () => {
    const svc = service();
    await expect(svc.get("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(svc.get("nope")).rejects.toBeInstanceOf(HarnessError);
  });

  it("sweepOrphans marks dead foreign rows and own rows with no execution as error, not own in-flight runs", async () => {
    const { repo, git } = await newRepo();
    const row = (pid: number, status: "running" | "queued" = "running") =>
      db.prisma.verificationRun.create({
        data: {
          machineId: "local", repoId: repo.id, kind: "check", status, command: "x", cwd: git.dir, exclusive: false,
          pid, branch: "main", commitSha: "abc", dirty: false, queuedAt: new Date(),
        },
      });
    const foreign = await row(999999);
    const lost = await row(PID, "queued");
    const svc = service();
    const live = await svc.start({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check",
      command: `node -e "setTimeout(()=>{},2000)"`, timeoutSec: 30, exclusive: false,
    });
    const n = await service().sweepOrphans(() => false);
    expect(n).toBeGreaterThanOrEqual(2);
    const f = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(f.status).toBe("error");
    expect(f.finishedAt).not.toBeNull();
    expect(f.stderrTail).toContain("999999");
    const l = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: lost.id } });
    expect(l.status).toBe("error");
    expect(l.stderrTail).toContain("no execution in flight");
    expect(["queued", "running"]).toContain((await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: live } })).status);
    expect((await svc.wait(live, 20)).status).toBe("passed");
  }, 60_000);

  it("get and wait mark an own-pid run with no execution in flight as error", async () => {
    const { repo, git } = await newRepo();
    const mk = () =>
      db.prisma.verificationRun.create({
        data: {
          machineId: "local", repoId: repo.id, kind: "check", status: "running", command: "x", cwd: git.dir, exclusive: false,
          pid: PID, branch: "main", commitSha: "abc", dirty: false, queuedAt: new Date(),
        },
      });
    const svc = service();
    const a = await mk();
    const viaGet = await svc.get(a.id);
    expect(viaGet.status).toBe("error");
    expect(viaGet.tail).toContain("no execution in flight");
    const row = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.finishedAt).not.toBeNull();
    const b = await mk();
    const t0 = Date.now();
    expect((await svc.wait(b.id, 10)).status).toBe("error");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("shutdown aborts running and queued runs, marks them error and kills the command", async () => {
    const { repo, git } = await newRepo();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "hm-shutdown-"));
    try {
      const pidFile = path.join(tmp, "pid.txt");
      const script = path.join(tmp, "long.js");
      await fs.writeFile(script, "require('fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);");
      const svc = service();
      const base = { repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check" as const, timeoutSec: 120 };
      const running = await svc.start({ ...base, exclusive: true, command: `node "${script}" "${pidFile}"` });
      // Same worktree: waits for the first run's slot.
      const queued = await svc.start({ ...base, exclusive: false, command: `node "${script}" "${path.join(tmp, "never.txt")}"` });
      let pid = 0;
      for (let i = 0; i < 100 && !pid; i++) {
        pid = Number(await fs.readFile(pidFile, "utf8").catch(() => "0"));
        if (!pid) await new Promise((r) => setTimeout(r, 100));
      }
      expect(pid).toBeGreaterThan(0);
      const t0 = Date.now();
      await svc.shutdown();
      expect(Date.now() - t0).toBeLessThan(6000);
      for (const id of [running, queued]) {
        const r = await db.prisma.verificationRun.findUniqueOrThrow({ where: { id } });
        expect(r.status, id).toBe("error");
        expect(r.stderrTail, id).toContain("harness process exiting");
        expect(r.finishedAt, id).not.toBeNull();
      }
      let gone = false;
      for (let i = 0; i < 20 && !gone; i++) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 100));
        } catch (e) {
          gone = (e as NodeJS.ErrnoException).code === "ESRCH";
        }
      }
      expect(gone).toBe(true);
      await expect(fs.access(path.join(tmp, "never.txt"))).rejects.toBeDefined();
      // After shutdown, a new run never executes.
      const late = await svc.start({ ...base, exclusive: false, command: `node -e "1"` });
      expect((await svc.wait(late, 10)).status).toBe("error");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  describe("secrets in the output", () => {
    const VALUE = "made-up-token-123";
    const secrets = { values: async () => [{ name: "JIRA", value: VALUE }] };
    const WITHHELD = "harness: output withheld, secrets could not be loaded for masking";
    const print = `node -e "process.stdout.write('out ${VALUE} end'); process.stderr.write('err ${VALUE} end')"`;
    const check = (repo: Repo, git: GitFixture, command: string) => ({
      repo, sessionId: null, machine: testMachine, worktreePath: git.dir, kind: "check" as const, command, timeoutSec: 30, exclusive: false,
    });

    it("are stored masked, with the secrets of the harness", async () => {
      const { repo, git } = await newRepo();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-run-secrets-"));
      try {
        const h = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(dir, "secret.key") });
        await h.secrets.create({ name: "JIRA", value: VALUE });
        const run = await h.runs.runToCompletion(check(repo, git, print));
        expect(run).toMatchObject({ status: "passed", stdoutTail: "out ***JIRA*** end", stderrTail: "err ***JIRA*** end" });
      } finally {
        await db.prisma.secret.deleteMany();
        await fs.rm(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it("are masked when the kept tail starts in the middle of one", async () => {
      const { repo, git } = await newRepo();
      // 65536 bytes are kept: the last 10 characters of the value, then the filler.
      const run = await service(secrets).runToCompletion(
        check(repo, git, `node -e "process.stdout.write('${VALUE}' + 'x'.repeat(65526))"`),
      );
      expect(run.status).toBe("passed");
      expect(run.stdoutTail.slice(0, 20)).toBe("***JIRA***xxxxxxxxxx");
      expect(run.stdoutTail).toHaveLength(65536);
    }, 60_000);

    it("are masked in the message of a command that cannot start", async () => {
      const { repo, git } = await newRepo();
      const run = await service(secrets).runToCompletion(check({ ...repo, shell: `no-shell-${VALUE}` }, git, ok));
      expect(run.status).toBe("error");
      expect(run.stderrTail).toContain("***JIRA***");
      expect(run.stderrTail).not.toContain(VALUE);
    }, 60_000);

    it("are masked when changed, deleted or unreadable by the end of the run", async () => {
      const { repo, git } = await newRepo();
      for (const after of [[{ name: "JIRA", value: "a-newer-token-456" }], []]) {
        const loads = [[{ name: "JIRA", value: VALUE }], after];
        const run = await service({ values: async () => loads.shift()! }).runToCompletion(check(repo, git, print));
        expect(run).toMatchObject({ status: "passed", stdoutTail: "out ***JIRA*** end", stderrTail: "err ***JIRA*** end" });
      }
    }, 60_000);

    it("are masked when added during the run", async () => {
      const { repo, git } = await newRepo();
      const loads = [[], [{ name: "JIRA", value: VALUE }]];
      const run = await service({ values: async () => loads.shift()! }).runToCompletion(check(repo, git, print));
      expect(run.stdoutTail).toBe("out ***JIRA*** end");
    }, 60_000);

    it("withholds the output when only one of the two loads fails", async () => {
      const { repo, git } = await newRepo();
      for (const failing of [1, 2]) {
        let n = 0;
        const values = async () => {
          if (++n === failing) throw new Error("no key");
          return [{ name: "JIRA", value: VALUE }];
        };
        const run = await service({ values }).runToCompletion(check(repo, git, print));
        expect(run).toMatchObject({ status: "passed", stdoutTail: WITHHELD, stderrTail: WITHHELD });
      }
    }, 60_000);

    it("withholds the output, not the result, when secrets cannot be loaded", async () => {
      const { repo, git } = await newRepo();
      const broken = {
        values: async () => {
          throw new Error("no key");
        },
      };
      const run = await service(broken).runToCompletion(check(repo, git, print));
      expect(run).toMatchObject({ status: "passed", exitCode: 0, stdoutTail: WITHHELD, stderrTail: WITHHELD });
      const silent = await service(broken).runToCompletion(check(repo, git, `node -e "process.exit(3)"`));
      expect(silent).toMatchObject({ status: "failed", exitCode: 3, stdoutTail: "", stderrTail: "" });
    }, 60_000);
  });

  it("timeoutFor defaults to 600", () => {
    expect(RunService.timeoutFor({})).toBe(600);
    expect(RunService.timeoutFor({ timeoutSec: null })).toBe(600);
    expect(RunService.timeoutFor({ timeoutSec: 42 })).toBe(42);
  });
});
