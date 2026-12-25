import { HarnessError } from "../errors.js";
import type { Repo, RunKind, RunStatus, VerificationRun } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { Machine } from "../machine/types.js";
import { lastLines, type ExecResult } from "../runner/exec.js";
import { acquireSlot, type Slot } from "../runner/queue.js";
import { maskSecrets } from "../secrets/mask.js";
import { recordEvent } from "./events.js";
import { isPidAlive } from "./liveness.js";
import type { SecretService } from "./secrets.js";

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
  /** The branch or commit changed while the run was queued or running: its result does not count. */
  headMoved: boolean;
}

export interface StartRunRequest {
  repo: Repo;
  sessionId: string | null;
  /** Where the worktree is and the command runs. */
  machine: Machine;
  worktreePath: string;
  kind: RunKind;
  command: string;
  timeoutSec: number;
  exclusive: boolean;
  featureId?: string;
  onFinished?: (run: VerificationRun) => Promise<void>;
}

type SecretValue = Awaited<ReturnType<SecretService["values"]>>[number];

const TERMINAL: RunStatus[] = ["passed", "failed", "timed_out", "error"];
const ACTIVE: RunStatus[] = ["queued", "running"];
const POLL_MS = 250;
const MAX_EVENT_NAME = 200;
const SHUTDOWN_WAIT_MS = 5000;
const MARK_ERROR_RETRY_MS = [0, 250, 1000];
const EXITING = "harness process exiting";
const WITHHELD = "harness: output withheld, secrets could not be loaded for masking";
const HEAD_MOVED = "harness: the branch or commit changed while this ran, so the result does not count";
const LOST = "harness: run lost by its own process (no execution in flight; the database connection was probably interrupted)";

/**
 * Runs this process is executing, across every RunService instance: a row owned by this pid that is
 * queued/running but not in here can never finish, so it is marked `error` instead of staying open.
 */
const PROCESS_IN_FLIGHT = new Set<string>();
/** start() calls between creating their row and registering it; while > 0, own rows are not judged lost. */
let pendingStarts = 0;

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
    headMoved: r.headMoved,
  };
}

/** True when the worktree is no longer on the run's branch and commit, or they cannot be read. */
async function hasMoved(run: VerificationRun, ops: Machine["ops"]): Promise<boolean> {
  try {
    const [branch, commitSha] = await Promise.all([ops.currentBranch(run.cwd), ops.headOf(run.cwd)]);
    return (branch ?? "HEAD") !== run.branch || commitSha !== run.commitSha;
  } catch {
    return true;
  }
}

function connectionLost(machine: Machine): string {
  return `the connection to ${machine.name} was lost`;
}

function appendNote(tail: string, note: string): string {
  return tail ? `${tail}\n${note}` : note;
}

export class RunService {
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly aborts = new Map<string, AbortController>();
  private shuttingDown = false;

  constructor(
    private readonly deps: HarnessDeps,
    private readonly secrets: Pick<SecretService, "values">,
  ) {}

  static timeoutFor(featureOrCheck: { timeoutSec?: number | null }): number {
    return featureOrCheck.timeoutSec ?? 600;
  }

  async start(req: StartRunRequest): Promise<string> {
    const { prisma, pid, now } = this.deps;
    const cwd = req.worktreePath;
    const { ops } = req.machine;
    const [branch, commitSha, dirty] = await Promise.all([ops.currentBranch(cwd), ops.headOf(cwd), ops.isDirty(cwd)]);
    pendingStarts++;
    let id: string;
    try {
      const row = await prisma.verificationRun.create({
        data: {
          repoId: req.repo.id,
          machineId: req.machine.id,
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
      id = row.id;
      PROCESS_IN_FLIGHT.add(id);
    } finally {
      pendingStarts--;
    }
    // Aborted with the reason that the run's row then shows.
    const abort = new AbortController();
    if (this.shuttingDown) abort.abort(EXITING);
    this.aborts.set(id, abort);
    const { closed } = req.machine;
    const onClosed = () => abort.abort(connectionLost(req.machine));
    closed.addEventListener("abort", onClosed);
    if (closed.aborted) onClosed();
    const p = this.execute(id, req, abort.signal).finally(() => {
      closed.removeEventListener("abort", onClosed);
      this.inflight.delete(id);
      this.aborts.delete(id);
      PROCESS_IN_FLIGHT.delete(id);
    });
    this.inflight.set(id, p);
    return id;
  }

  async runToCompletion(req: StartRunRequest): Promise<VerificationRun> {
    const id = await this.start(req);
    await this.inflight.get(id);
    return this.reconcile(await this.row(id));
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
      const r = await this.reconcile(await this.row(runId));
      if (TERMINAL.includes(r.status) || Date.now() >= deadline) return toView(r);
      const t = sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
      await t.promise;
    }
  }

  async get(runId: string): Promise<RunView> {
    return toView(await this.reconcile(await this.row(runId)));
  }

  /**
   * Marks runs that can never finish as `error`: rows of dead processes, and rows of this process with
   * no execution in flight (e.g. a Postgres restart killed the slot connection and the final write).
   */
  async sweepOrphans(isAlive: (pid: number) => boolean = isPidAlive): Promise<number> {
    const { prisma, pid, now } = this.deps;
    const rows = await prisma.verificationRun.findMany({
      where: { status: { in: ACTIVE }, pid: { not: null } },
    });
    let n = 0;
    for (const r of rows) {
      if (r.pid === null) continue;
      let note: string;
      if (r.pid === pid) {
        if (!this.isLost(r)) continue;
        note = LOST;
      } else {
        if (isAlive(r.pid)) continue;
        note = `harness: owning process ${r.pid} exited`;
      }
      const res = await prisma.verificationRun.updateMany({
        where: { id: r.id, status: { in: ACTIVE } },
        data: { status: "error", finishedAt: now(), stderrTail: appendNote(r.stderrTail, note) },
      });
      n += res.count;
    }
    return n;
  }

  /**
   * Stops every run this service is executing: aborts it (the command's process tree is killed, a
   * queued run stops waiting for its slot), marks the row `error` ("harness process exiting"),
   * releases its slot, and waits up to ~5 s for the executions to settle. Runs started afterwards
   * fail at once. Call it before the process exits. A hard crash still orphans the commands'
   * processes: there is no Windows job object tying them to this process, so only the rows are
   * cleaned up later (sweepOrphans).
   */
  async shutdown(timeoutMs = SHUTDOWN_WAIT_MS): Promise<void> {
    this.shuttingDown = true;
    const ids = [...this.inflight.keys()];
    for (const a of this.aborts.values()) a.abort(EXITING);
    const t = sleep(timeoutMs);
    try {
      await Promise.race([Promise.allSettled([...this.inflight.values()]), t.promise]);
    } finally {
      t.cancel();
    }
    if (ids.length === 0) return;
    // Executions that did not settle in time: close their rows anyway.
    await this.deps.prisma.verificationRun
      .updateMany({
        where: { id: { in: ids }, status: { in: ACTIVE } },
        data: { status: "error", finishedAt: this.deps.now(), stderrTail: `harness: ${EXITING}` },
      })
      .catch(() => undefined);
  }

  private isLost(r: VerificationRun): boolean {
    return r.pid === this.deps.pid && ACTIVE.includes(r.status) && !PROCESS_IN_FLIGHT.has(r.id) && pendingStarts === 0;
  }

  /** Returns the row, first closing it as `error` when it is this process's and can never finish. */
  private async reconcile(r: VerificationRun): Promise<VerificationRun> {
    if (!this.isLost(r)) return r;
    await this.deps.prisma.verificationRun.updateMany({
      where: { id: r.id, status: { in: ACTIVE } },
      data: { status: "error", finishedAt: this.deps.now(), stderrTail: appendNote(r.stderrTail, LOST) },
    });
    return this.row(r.id);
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

  /** Every readable secret, or null when they cannot be loaded. */
  private loadSecrets(): Promise<SecretValue[] | null> {
    return this.secrets.values().catch(() => null);
  }

  /**
   * The outputs with the user's secrets masked: those from `before` the command started, which may have
   * been changed or deleted since, and the current ones. Never rejects: what cannot be masked is withheld.
   */
  private async masked(outputs: string[], before: SecretValue[] | null): Promise<string[]> {
    if (outputs.every((o) => o === "")) return outputs;
    const after = await this.loadSecrets();
    if (!before || !after) return outputs.map((o) => (o === "" ? "" : WITHHELD));
    const secrets = [...new Map([...before, ...after].map((s) => [`${s.name}\0${s.value}`, s])).values()];
    return outputs.map((o) => maskSecrets(o, secrets));
  }

  /** Never rejects. */
  private async execute(runId: string, req: StartRunRequest, signal: AbortSignal): Promise<void> {
    const { prisma, databaseUrl, now } = this.deps;
    let slot: Slot | undefined;
    let final: VerificationRun | null = null;
    try {
      try {
        slot = await acquireSlot(databaseUrl, {
          machineId: req.machine.id,
          repoId: req.repo.id,
          worktreePath: req.worktreePath,
          exclusive: req.exclusive,
          maxParallel: req.machine.maxParallelRuns,
          signal,
        });
        let status: RunStatus;
        let res: Partial<ExecResult> = {};
        /** Why the command could not run. */
        let failure = "";
        let before: SecretValue[] | null = [];
        /** The harness's own words: kept when the output is withheld. */
        let note = "";
        let headMoved = false;
        if (signal.aborted) {
          status = "error";
          note = `harness: ${signal.reason}`;
        } else {
          const row = await prisma.verificationRun.update({
            where: { id: runId },
            data: { status: "running", startedAt: now() },
          });
          before = await this.loadSecrets();
          try {
            res = await req.machine.ops.exec(
              { command: req.command, cwd: req.worktreePath, shell: req.repo.shell, timeoutSec: req.timeoutSec },
              signal,
            );
            if (res.aborted) {
              status = "error";
              note = `harness: ${signal.reason}`;
            } else {
              status = res.timedOut ? "timed_out" : res.exitCode === 0 ? "passed" : "failed";
              headMoved = await hasMoved(row, req.machine.ops);
              if (req.machine.closed.aborted) {
                // Nobody could say whether the code moved: not a result, and not a move either.
                status = "error";
                headMoved = false;
                note = `harness: ${connectionLost(req.machine)}`;
              } else if (headMoved) note = HEAD_MOVED;
            }
          } catch (e) {
            status = "error";
            if (signal.aborted) note = `harness: ${signal.reason}`;
            else failure = e instanceof Error ? e.message : String(e);
          }
        }
        const [stdout = "", stderr = ""] = await this.masked([res.stdoutTail ?? "", failure || (res.stderrTail ?? "")], before);
        final = await prisma.verificationRun.update({
          where: { id: runId },
          data: {
            status,
            exitCode: res.exitCode ?? null,
            durationMs: res.durationMs ?? null,
            headMoved,
            stdoutTail: stdout,
            stderrTail: note ? appendNote(stderr, note) : stderr,
            finishedAt: now(),
          },
        });
      } catch (e) {
        final = await this.markError(runId, signal.aborted ? signal.reason : e);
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

  /** Retries briefly (the database may be coming back); null when it never succeeds. */
  private async markError(runId: string, e: unknown): Promise<VerificationRun | null> {
    for (const delay of MARK_ERROR_RETRY_MS) {
      if (delay > 0) await sleep(delay).promise;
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
        // try again
      }
    }
    return null;
  }
}
