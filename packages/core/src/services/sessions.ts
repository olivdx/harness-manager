import { HarnessError } from "../errors.js";
import type { Prisma, Repo, Session } from "../generated/prisma/client.js";
import type { WorktreeInfo } from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import { isUniqueViolation } from "./db-errors.js";
import { isPidAlive } from "./liveness.js";

export interface CloseData {
  status: "clean" | "unclean";
  endCommit: string;
  summary: string;
  notes: object;
  handoffReport: object;
  forceReason?: string;
}

export class SessionService {
  constructor(private readonly deps: HarnessDeps) {}

  findOpen(repoId: string, worktreePath: string): Promise<Session | null> {
    return this.deps.prisma.session.findFirst({ where: { repoId, worktreePath, status: "open" } });
  }

  async openOrReuse(
    repo: Repo,
    info: WorktreeInfo,
  ): Promise<{ session: Session; reused: boolean; previous: Session | null }> {
    const { prisma, now, pid } = this.deps;
    const existing = await this.findOpen(repo.id, info.worktreePath);
    if (existing) {
      const session = await prisma.session.update({
        where: { id: existing.id },
        data: { pid, lastSeenAt: now() },
      });
      return { session, reused: true, previous: await this.previous(repo.id, info.worktreePath) };
    }
    const previous = await this.previous(repo.id, info.worktreePath);
    try {
      const at = now();
      const session = await prisma.session.create({
        data: {
          repoId: repo.id,
          worktreePath: info.worktreePath,
          branch: info.branch ?? "HEAD",
          startCommit: info.headSha,
          pid,
          lastSeenAt: at,
          startedAt: at,
        },
      });
      return { session, reused: false, previous };
    } catch (e) {
      if (!isUniqueViolation(e, "worktreePath")) throw e;
      const winner = await this.findOpen(repo.id, info.worktreePath);
      if (!winner) throw e;
      return { session: winner, reused: true, previous };
    }
  }

  private previous(repoId: string, worktreePath: string): Promise<Session | null> {
    return this.deps.prisma.session.findFirst({
      where: { repoId, worktreePath, status: { not: "open" } },
      orderBy: { startedAt: "desc" },
    });
  }

  async requireOpen(repo: Repo, info: WorktreeInfo): Promise<Session> {
    const open = await this.findOpen(repo.id, info.worktreePath);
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

  close(sessionId: string, data: CloseData): Promise<Session> {
    return this.deps.prisma.session.update({
      where: { id: sessionId },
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
  }

  async abandonForPid(pid: number): Promise<number> {
    const r = await this.deps.prisma.session.updateMany({
      where: { pid, status: "open" },
      data: { status: "abandoned", endedAt: this.deps.now() },
    });
    return r.count;
  }

  async sweepDead(repoId: string, isAlive: (pid: number) => boolean = isPidAlive): Promise<number> {
    const open = await this.deps.prisma.session.findMany({
      where: { repoId, status: "open", pid: { not: this.deps.pid } },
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
