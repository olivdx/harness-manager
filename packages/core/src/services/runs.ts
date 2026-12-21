import { HarnessError } from "../errors.js";
import type { Repo, RunKind, RunStatus, VerificationRun } from "../generated/prisma/client.js";
import { currentBranch, headOf, isDirty } from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import { execCommand, lastLines, type ExecResult } from "../runner/exec.js";
import { acquireSlot, type Slot } from "../runner/queue.js";
import { recordEvent } from "./events.js";
import { isPidAlive } from "./liveness.js";

export interface RunView {
  id: string;
  kind: RunKind;
  status: RunStatus;
  command: string;
  exitCode: number | null;
  durationMs: number | null;
  /** Last 100 lines of stdout, then stderr. */
  tail: string;
  branch: string;
  commitSha: string;
  dirty: boolean;
}

export interface StartRunRequest {
  repo: Repo;
  sessionId: string | null;
  worktreePath: string;
  kind: RunKind;
  command: string;
  timeoutSec: number;
  exclusive: boolean;
  featureId?: string;
  onFinished?: (run: VerificationRun) => Promise<void>;
}

const TERMINAL: RunStatus[] = ["passed", "failed", "timed_out", "error"];
const POLL_MS = 250;
const MAX_EVENT_NAME = 200;

function sleep(ms: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

function toView(r: VerificationRun): RunView {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    command: r.command,
    exitCode: r.exitCode,
    durationMs: r.durationMs,
    tail: lastLines(r.stdoutTail + (r.stderrTail ? "\n" + r.stderrTail : ""), 100),
    branch: r.branch,
    commitSha: r.commitSha,
    dirty: r.dirty,
  };
}

export class RunService {
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(private readonly deps: HarnessDeps) {}

  static timeoutFor(featureOrCheck: { timeoutSec?: number | null }): number {
    return featureOrCheck.timeoutSec ?? 600;
  }

  async start(req: StartRunRequest): Promise<string> {
    const { prisma, pid, now } = this.deps;
    const cwd = req.worktreePath;
    const [branch, commitSha, dirty] = await Promise.all([currentBranch(cwd), headOf(cwd), isDirty(cwd)]);
    const row = await prisma.verificationRun.create({
      data: {
        repoId: req.repo.id,
        sessionId: req.sessionId,
        featureId: req.featureId,
        kind: req.kind,
        status: "queued",
        command: req.command,
        cwd,
        shell: req.repo.shell,
        exclusive: req.exclusive,
        pid,
        branch: branch ?? "HEAD",
        commitSha,
        dirty,
        queuedAt: now(),
      },
    });
    const p = this.execute(row.id, req).finally(() => this.inflight.delete(row.id));
    this.inflight.set(row.id, p);
    return row.id;
  }

  async runToCompletion(req: StartRunRequest): Promise<VerificationRun> {
    const id = await this.start(req);
    await this.inflight.get(id);
    return this.row(id);
  }

  async wait(runId: string, waitSec: number): Promise<RunView> {
    const own = this.inflight.get(runId);
    if (own) {
      const t = sleep(waitSec * 1000);
      try {
        await Promise.race([own, t.promise]);
      } finally {
        t.cancel();
      }
      return this.get(runId);
    }
    const deadline = Date.now() + waitSec * 1000;
    for (;;) {
      const r = await this.row(runId);
      if (TERMINAL.includes(r.status) || Date.now() >= deadline) return toView(r);
      const t = sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
      await t.promise;
    }
  }

  async get(runId: string): Promise<RunView> {
    return toView(await this.row(runId));
  }

  async sweepOrphans(isAlive: (pid: number) => boolean = isPidAlive): Promise<number> {
    const { prisma, pid, now } = this.deps;
    const rows = await prisma.verificationRun.findMany({
      where: { status: { in: ["queued", "running"] }, pid: { not: null } },
    });
    let n = 0;
    for (const r of rows) {
      if (r.pid === null || r.pid === pid || isAlive(r.pid)) continue;
      const note = `harness: owning process ${r.pid} exited`;
      const res = await prisma.verificationRun.updateMany({
        where: { id: r.id, status: { in: ["queued", "running"] } },
        data: {
          status: "error",
          finishedAt: now(),
          stderrTail: r.stderrTail ? `${r.stderrTail}\n${note}` : note,
        },
      });
      n += res.count;
    }
    return n;
  }

  private async row(runId: string): Promise<VerificationRun> {
    const r = await this.deps.prisma.verificationRun.findUnique({ where: { id: runId } });
    if (!r) throw new HarnessError({
      code: "NOT_FOUND",
      error: `run ${runId} not found`,
      why: "no verification run with this id exists",
      fix: "use a runId returned by a verify/check/setup call",
    });
    return r;
  }

  /** Never rejects. */
  private async execute(runId: string, req: StartRunRequest): Promise<void> {
    const { prisma, databaseUrl, maxParallelRuns, now } = this.deps;
    let slot: Slot | undefined;
    let final: VerificationRun | null = null;
    try {
      try {
        slot = await acquireSlot(databaseUrl, {
          repoId: req.repo.id,
          worktreePath: req.worktreePath,
          exclusive: req.exclusive,
          maxParallel: maxParallelRuns,
        });
        await prisma.verificationRun.update({
          where: { id: runId },
          data: { status: "running", startedAt: now() },
        });
        let status: RunStatus;
        let res: Partial<ExecResult> = {};
        let errMsg = "";
        try {
          res = await execCommand({
            command: req.command,
            cwd: req.worktreePath,
            shell: req.repo.shell,
            timeoutSec: req.timeoutSec,
          });
          status = res.timedOut ? "timed_out" : res.exitCode === 0 ? "passed" : "failed";
        } catch (e) {
          status = "error";
          errMsg = e instanceof Error ? e.message : String(e);
        }
        final = await prisma.verificationRun.update({
          where: { id: runId },
          data: {
            status,
            exitCode: res.exitCode ?? null,
            durationMs: res.durationMs ?? null,
            stdoutTail: res.stdoutTail ?? "",
            stderrTail: status === "error" ? errMsg : (res.stderrTail ?? ""),
            finishedAt: now(),
          },
        });
      } catch (e) {
        final = await this.markError(runId, e);
      } finally {
        if (slot) await slot.release().catch(() => undefined);
      }
      if (!final) return;
      let hookError: string | undefined;
      if (req.onFinished) {
        try {
          await req.onFinished(final);
        } catch (e) {
          hookError = e instanceof Error ? e.message : String(e);
        }
      }
      if (req.sessionId) {
        const name = `${req.kind}: ${req.command}`;
        await recordEvent(prisma, req.sessionId, {
          kind: "run",
          name: name.length > MAX_EVENT_NAME ? name.slice(0, MAX_EVENT_NAME - 1) + "…" : name,
          ok: final.status === "passed",
          durationMs: final.durationMs ?? undefined,
          output: { runId, status: final.status, exitCode: final.exitCode, onFinishedError: hookError },
        });
      }
    } catch {
      // the in-flight promise must never reject
    }
  }

  private async markError(runId: string, e: unknown): Promise<VerificationRun | null> {
    try {
      return await this.deps.prisma.verificationRun.update({
        where: { id: runId },
        data: {
          status: "error",
          stderrTail: `harness: ${e instanceof Error ? e.message : String(e)}`,
          finishedAt: this.deps.now(),
        },
      });
    } catch {
      return null;
    }
  }
}
