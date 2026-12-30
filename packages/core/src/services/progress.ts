import type { HarnessDeps } from "../harness.js";
import type { Machine } from "../machine/index.js";

/** What an active task's worktree adds to main, as last read from git. */
export interface TaskProgress {
  commits: number;
  files: number;
  /** When a file was last edited or committed; null when that is unknown. */
  changedAt: Date | null;
}

interface Held {
  id: string;
  machineId: string;
  worktree: string;
  mainBranch: string | null;
}

/**
 * Reads the progress of every `active` task from git, on the machine that has its worktree, and keeps it in
 * memory, so that a dashboard request never runs git. A task that could not be read has no progress: old
 * numbers are never kept.
 */
export class ProgressService {
  private readonly byFeature = new Map<string, TaskProgress>();
  /** Tasks whose machine has not answered yet, also after their time was up. */
  private readonly waiting = new Set<string>();
  private readonly everyMs: number;
  private readonly timeoutMs: number;
  private readonly parallel: number;
  private timer: NodeJS.Timeout | undefined;
  private sweeping: Promise<void> | undefined;

  constructor(
    private readonly deps: HarnessDeps,
    private readonly local: Machine,
    private readonly connected: () => Machine[],
    opts: { everyMs?: number; timeoutMs?: number; parallel?: number } = {},
  ) {
    this.everyMs = opts.everyMs ?? 15_000;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.parallel = opts.parallel ?? 4;
  }

  /** Sweeps now and then every 15 s. A failed sweep is tried again at the next one. */
  start(): void {
    if (this.timer) return;
    const sweep = () => void this.sweep().catch(() => this.byFeature.clear());
    this.timer = setInterval(sweep, this.everyMs);
    this.timer.unref();
    sweep();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  of(featureId: string): TaskProgress | null {
    return this.byFeature.get(featureId) ?? null;
  }

  /** Reads every active task once; joins the sweep that is under way, if any. */
  sweep(): Promise<void> {
    this.sweeping ??= this.readAll().finally(() => (this.sweeping = undefined));
    return this.sweeping;
  }

  private async readAll(): Promise<void> {
    const rows = await this.deps.prisma.feature.findMany({
      where: { state: "active", claimWorktree: { not: null }, claimMachineId: { not: null } },
      select: { id: true, claimMachineId: true, claimWorktree: true, repo: { select: { mainBranch: true } } },
    });
    const held = rows.map((r): Held => ({
      id: r.id,
      machineId: r.claimMachineId as string,
      worktree: r.claimWorktree as string,
      mainBranch: r.repo.mainBranch,
    }));
    const ids = new Set(held.map((h) => h.id));
    for (const id of this.byFeature.keys()) if (!ids.has(id)) this.byFeature.delete(id);
    const machines = new Map([...this.connected(), this.local].map((m) => [m.id, m]));
    const next = held.values();
    await Promise.all(
      Array.from({ length: this.parallel }, async () => {
        for (const h of next) await this.read(h, machines.get(h.machineId));
      }),
    );
  }

  private async read(h: Held, machine: Machine | undefined): Promise<void> {
    if (this.waiting.has(h.id)) return;
    const progress = machine ? await this.measure(h, machine) : null;
    if (progress) this.byFeature.set(h.id, progress);
    else this.byFeature.delete(h.id);
  }

  /** null when the machine fails, does not know the operation, or takes too long. */
  private async measure(h: Held, { ops }: Machine): Promise<TaskProgress | null> {
    this.waiting.add(h.id);
    const answer = (async () => ops.worktreeProgress(h.worktree, await ops.detectMainBranch(h.worktree, h.mainBranch)))()
      .catch(() => null)
      .finally(() => this.waiting.delete(h.id));
    let timer: NodeJS.Timeout | undefined;
    const tooLate = new Promise<null>((resolve) => (timer = setTimeout(resolve, this.timeoutMs, null)));
    const p = await Promise.race([answer, tooLate]);
    clearTimeout(timer);
    if (!p) return null;
    const changedAt = p.changedMsAgo === null ? null : new Date(this.deps.now().getTime() - p.changedMsAgo);
    return { commits: p.commits, files: p.files, changedAt };
  }
}
