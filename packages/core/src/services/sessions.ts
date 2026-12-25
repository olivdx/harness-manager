import { HarnessError } from "../errors.js";
import type { Prisma, Repo, Session } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { Checkout } from "../machine/types.js";
import { isUniqueViolation } from "./db-errors.js";
import { isPidAlive } from "./liveness.js";
import { whileNotRevoked } from "./revocation.js";

export interface CloseData {
  status: "clean" | "unclean";
  endCommit: string;
  summary: string;
  notes: object;
  handoffReport: object;
  forceReason?: string;
}

/** A worktree is a path on a machine: the same path elsewhere is another worktree. */
function worktreeOf(info: Checkout): { machineId: string; worktreePath: string } {
  return { machineId: info.machine.id, worktreePath: info.worktreePath };
}

export class SessionService {
  constructor(private readonly deps: HarnessDeps) {}

  findOpen(repoId: string, info: Checkout): Promise<Session | null> {
    return this.deps.prisma.session.findFirst({ where: { repoId, ...worktreeOf(info), status: "open" } });
  }

  async openOrReuse(
    repo: Repo,
    info: Checkout,
  ): Promise<{ session: Session; reused: boolean; previous: Session | null }> {
    const { prisma, now, pid } = this.deps;
    const existing = await this.findOpen(repo.id, info);
    if (existing) {
      const session = await prisma.session.update({
        where: { id: existing.id },
        data: { pid, lastSeenAt: now() },
      });
      return { session, reused: true, previous: await this.previous(repo.id, info) };
    }
    const previous = await this.previous(repo.id, info);
    try {
      const at = now();
      const session = await whileNotRevoked(prisma, info.machine.id, (tx) =>
        tx.session.create({
          data: {
            repoId: repo.id,
            ...worktreeOf(info),
            branch: info.branch ?? "HEAD",
            startCommit: info.headSha,
            pid,
            lastSeenAt: at,
            startedAt: at,
          },
        }),
      );
      return { session, reused: false, previous };
    } catch (e) {
      if (!isUniqueViolation(e, "worktreePath")) throw e;
      const winner = await this.findOpen(repo.id, info);
      if (!winner) throw e;
      return { session: winner, reused: true, previous };
    }
  }

  private previous(repoId: string, info: Checkout): Promise<Session | null> {
    return this.deps.prisma.session.findFirst({
      where: { repoId, ...worktreeOf(info), status: { not: "open" } },
      orderBy: { startedAt: "desc" },
    });
  }

  async requireOpen(repo: Repo, info: Checkout): Promise<Session> {
    const open = await this.findOpen(repo.id, info);
    if (!open) {
      throw new HarnessError({
        code: "NO_OPEN_SESSION",
        error: "No open session for this worktree",
        why: `Worktree ${info.worktreePath} has no open session.`,
        fix: "Call harness_get_context first.",
      });
    }
    return this.deps.prisma.session.update({
      where: { id: open.id },
      data: { lastSeenAt: this.deps.now(), pid: this.deps.pid },
    });
  }

  /** Like requireOpen, but a worktree without an open session is not an error: returns null. */
  async touchOpen(repo: Repo, info: Checkout): Promise<Session | null> {
    const open = await this.findOpen(repo.id, info);
    if (!open) return null;
    return this.deps.prisma.session.update({
      where: { id: open.id },
      data: { lastSeenAt: this.deps.now(), pid: this.deps.pid },
    });
  }

  /** Closes an open session; a session already closed (or abandoned) keeps its first report. */
  async close(sessionId: string, data: CloseData): Promise<Session> {
    const { prisma } = this.deps;
    const { count } = await prisma.session.updateMany({
      where: { id: sessionId, status: "open" },
      data: {
        status: data.status,
        endCommit: data.endCommit,
        summary: data.summary,
        notes: data.notes as Prisma.InputJsonValue,
        handoffReport: data.handoffReport as Prisma.InputJsonValue,
        forceReason: data.forceReason ?? null,
        endedAt: this.deps.now(),
      },
    });
    if (count === 0) {
      const current = await prisma.session.findUnique({ where: { id: sessionId }, select: { status: true } });
      throw new HarnessError({
        code: "INVALID_STATE",
        error: current ? `Session ${sessionId} is already ${current.status}.` : `Session ${sessionId} does not exist.`,
        why: "Only an open session can be handed off; a closed session keeps the report it was closed with.",
        fix: "Call harness_get_context to open a new session for this worktree, then hand off from it.",
      });
    }
    return prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
  }

  async abandonForPid(pid: number): Promise<number> {
    const r = await this.deps.prisma.session.updateMany({
      where: { pid, status: "open" },
      data: { status: "abandoned", endedAt: this.deps.now() },
    });
    return r.count;
  }

  /** Abandons the session if it is still open; returns whether it changed. */
  async abandonIfOpen(sessionId: string): Promise<boolean> {
    const r = await this.deps.prisma.session.updateMany({
      where: { id: sessionId, status: "open" },
      data: { status: "abandoned", endedAt: this.deps.now() },
    });
    return r.count > 0;
  }

  async sweepDead(repoId: string, isAlive: (pid: number) => boolean = isPidAlive): Promise<number> {
    return this.abandonDead({ repoId }, isAlive);
  }

  /** `sweepDead` across every repo: a host server's startup cleanup of sessions left by a killed process. */
  async sweepAllDead(isAlive: (pid: number) => boolean = isPidAlive): Promise<number> {
    return this.abandonDead({}, isAlive);
  }

  private async abandonDead(scope: { repoId?: string }, isAlive: (pid: number) => boolean): Promise<number> {
    const open = await this.deps.prisma.session.findMany({
      where: { ...scope, status: "open", pid: { not: this.deps.pid } },
      select: { id: true, pid: true },
    });
    const dead = open.filter((s) => !isAlive(s.pid)).map((s) => s.id);
    if (dead.length === 0) return 0;
    const r = await this.deps.prisma.session.updateMany({
      where: { id: { in: dead }, status: "open" },
      data: { status: "abandoned", endedAt: this.deps.now() },
    });
    return r.count;
  }
}
