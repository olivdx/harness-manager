import type {
  Agent,
  Decision,
  Document,
  FeatureState,
  Repo,
  RepoStatus,
  RunKind,
  RunStatus,
  Session,
  SessionEvent,
  VerificationRun,
} from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { ClientInfo, MachineService } from "./machines.js";
import type { ProgressService, TaskProgress } from "./progress.js";
import { skillKeys } from "./required-skills.js";

/** Live status of an open session. */
export type SessionLiveStatus = "working" | "running_check" | "quiet";
/**
 * Live status of an agent row: an open session's status, or for an `active` claim with no open
 * session `paused` (it was handed off with a pauseNote) or `orphaned` (no note: the agent died).
 */
export type LiveStatus = SessionLiveStatus | "paused" | "orphaned";

const QUIET_AFTER_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const FEATURE_STATES: FeatureState[] = ["not_started", "active", "blocked", "passing", "merged"];
const FAILED_STATUSES: RunStatus[] = ["failed", "timed_out", "error"];

/** An active run wins; else an event or a file change less than 5 minutes old means working; else quiet. */
export function liveStatus(i: {
  lastEventAt: Date | null;
  lastChangeAt?: Date | null;
  hasActiveRun: boolean;
  now: Date;
}): SessionLiveStatus {
  if (i.hasActiveRun) return "running_check";
  const recent = (at: Date | null | undefined) => !!at && i.now.getTime() - at.getTime() < QUIET_AFTER_MS;
  return recent(i.lastEventAt) || recent(i.lastChangeAt) ? "working" : "quiet";
}

export interface CheckCommand {
  name: string;
  command: string;
  timeoutSec: number;
  exclusive: boolean;
}

export interface RepoSummary {
  id: string;
  name: string;
  description: string | null;
  status: RepoStatus;
  /** The repo's main checkout on each machine that has one. */
  checkouts: Array<{ machineName: string; localPath: string }>;
  tasksDone: number;
  tasksTotal: number;
  agentsLive: number;
  runsActive: number;
  readyToMerge: number;
  uncleanSessions: number;
  lastActivityAt: Date | null;
}

export interface RepoDetail extends RepoSummary {
  rootCommit: string;
  remoteUrl: string | null;
  mainBranch: string | null;
  setupCommand: string | null;
  shell: string | null;
  hardConstraints: string[];
  checkCommands: CheckCommand[];
  queue: Record<FeatureState, number>;
  createdAt: Date;
  updatedAt: Date;
}

export interface LiveAgent {
  sessionId: string | null;
  repoId: string;
  repoName: string;
  worktreePath: string;
  machineName: string | null;
  /** The programs whose open connections work in this session, without duplicates; empty without a session. */
  clients: ClientInfo[];
  branch: string | null;
  status: LiveStatus;
  claim: { key: string; behavior: string; state: FeatureState } | null;
  /** The claim's handoff note; set only on a `paused` row. */
  pauseNote: string | null;
  /** What the worktree has changed for its `active` claim; null without one and when it could not be read. */
  progress: TaskProgress | null;
  lastEvent: { name: string; at: Date; ok: boolean } | null;
  startedAt: Date | null;
}

export interface LiveView {
  agents: LiveAgent[];
  runs: LiveRun[];
  /** Tasks in `passing` (ready to merge): the total, and per repo id (repos with none are left out). */
  readyToMerge: { total: number; byRepo: Record<string, number> };
}

export interface LiveRun {
  id: string;
  repoId: string;
  worktreePath: string;
  machineName: string | null;
  kind: RunKind;
  command: string;
  status: "queued" | "running";
  elapsedMs: number;
  featureKey: string | null;
}

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

export interface FeatureRow {
  id: string;
  key: string;
  behavior: string;
  description: string | null;
  verification: string;
  state: FeatureState;
  dependsOn: string[];
  requiredSkills: string[];
  claimWorktree: string | null;
  /** The machine `claimWorktree` is on. */
  machineName: string | null;
  claimBranch: string | null;
  pauseNote: string | null;
  blockedReason: string | null;
  /** What the worktree has changed; null unless the task is `active`, and when it could not be read. */
  progress: TaskProgress | null;
  stale: boolean;
  regressed: boolean;
  verificationEdited: boolean;
  mergedAt: Date | null;
  lastRun: { id: string; status: RunStatus; durationMs: number | null; finishedAt: Date | null } | null;
  passedRun: { id: string; commitSha: string; branch: string; diffStat: DiffStat | null } | null;
}

export interface RunStatDay {
  date: string;
  passed: number;
  failed: number;
}

/** `machineName`: the machine `worktreePath` is on. */
export type SessionRow = Session & { machineName: string | null };
export type SessionDetail = SessionRow & { events: SessionEvent[] };
/** `machineName`: the machine `cwd` is on. */
export type RunDetail = VerificationRun & { featureKey: string | null; machineName: string | null };
export interface TimelineEntry {
  at: Date;
  kind: "state_change" | "run";
  label: string;
  runId?: string;
}
export interface RepoNotesView {
  knownIssues: string[];
  nextSteps: string[];
  updatedAt: Date | null;
}
export type DocListItem = Omit<Document, "body">;

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function diffStatOf(v: unknown): DiffStat | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" ? x : 0);
  return { files: n(o.files), insertions: n(o.insertions), deletions: n(o.deletions) };
}

const MACHINE_NAME = { select: { name: true } } as const;

/** Replaces a row's joined machine by its name. */
function named<T extends { machine: { name: string } }>({ machine, ...row }: T): Omit<T, "machine"> & { machineName: string } {
  return { ...row, machineName: machine.name };
}

function emptyQueue(): Record<FeatureState, number> {
  return { not_started: 0, active: 0, blocked: 0, passing: 0, merged: 0 };
}

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function latest(dates: Array<Date | null | undefined>): Date | null {
  let max: Date | null = null;
  for (const d of dates) if (d && (!max || d.getTime() > max.getTime())) max = d;
  return max;
}

/** Read-only projections for the dashboard/API. Never writes. */
export class ReadService {
  constructor(
    private readonly deps: HarnessDeps,
    /** The live connections of this process. */
    private readonly connections: Pick<MachineService, "clientsOf"> = { clientsOf: () => [] },
    private readonly progress: Pick<ProgressService, "of"> = { of: () => null },
  ) {}

  private progressOf(f: { id: string; state: FeatureState } | undefined): TaskProgress | null {
    return f?.state === "active" ? this.progress.of(f.id) : null;
  }

  private async summaries(repoId?: string): Promise<Array<RepoSummary & { _row: unknown }>> {
    const { prisma } = this.deps;
    const where = repoId ? { repoId } : {};
    // Last activity = the latest Session.lastSeenAt (every tool call with an open session touches it)
    // or VerificationRun.finishedAt (a verify finishing after the last tool call), taken from the
    // aggregates below: no scan of the unbounded SessionEvent table.
    const [repos, featureG, sessionG, runG] = await Promise.all([
      prisma.repo.findMany({
        where: repoId ? { id: repoId } : {},
        include: { checkouts: { include: { machine: MACHINE_NAME }, orderBy: { machine: { name: "asc" } } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      prisma.feature.groupBy({ by: ["repoId", "state"], where, _count: { _all: true } }),
      prisma.session.groupBy({ by: ["repoId", "status"], where, _count: { _all: true }, _max: { lastSeenAt: true } }),
      prisma.verificationRun.groupBy({
        by: ["repoId", "status"],
        where,
        _count: { _all: true },
        _max: { finishedAt: true },
      }),
    ]);
    return repos.map((r) => {
      const f = (state: FeatureState) =>
        featureG.find((g) => g.repoId === r.id && g.state === state)?._count._all ?? 0;
      const s = (status: string) => sessionG.find((g) => g.repoId === r.id && g.status === status)?._count._all ?? 0;
      const run = (status: string) => runG.find((g) => g.repoId === r.id && g.status === status)?._count._all ?? 0;
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        status: r.status,
        checkouts: r.checkouts.map((c) => ({ machineName: c.machine.name, localPath: c.localPath })),
        tasksDone: f("passing") + f("merged"),
        tasksTotal: FEATURE_STATES.reduce((n, st) => n + f(st), 0),
        agentsLive: s("open"),
        runsActive: run("queued") + run("running"),
        readyToMerge: f("passing"),
        uncleanSessions: s("unclean"),
        lastActivityAt: latest([
          ...sessionG.filter((g) => g.repoId === r.id).map((g) => g._max.lastSeenAt),
          ...runG.filter((g) => g.repoId === r.id).map((g) => g._max.finishedAt),
        ]),
        _row: r,
      };
    });
  }

  async listRepos(): Promise<RepoSummary[]> {
    return (await this.summaries()).map(({ _row, ...s }) => s);
  }

  async repo(id: string): Promise<RepoDetail | null> {
    const [s] = await this.summaries(id);
    if (!s) return null;
    const { _row, ...summary } = s;
    const r = _row as Repo;
    const groups = await this.deps.prisma.feature.groupBy({
      by: ["state"],
      where: { repoId: id },
      _count: { _all: true },
    });
    const queue = emptyQueue();
    for (const g of groups) queue[g.state] = g._count._all;
    return {
      ...summary,
      rootCommit: r.rootCommit,
      remoteUrl: r.remoteUrl,
      mainBranch: r.mainBranch,
      setupCommand: r.setupCommand,
      shell: r.shell,
      hardConstraints: strings(r.hardConstraints),
      checkCommands: Array.isArray(r.checkCommands) ? (r.checkCommands as unknown as CheckCommand[]) : [],
      queue,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  /**
   * Open sessions, plus `active` claims whose worktree has no open session (`paused` with a
   * pauseNote, else `orphaned`). A `blocked` claim is a deliberate stop: it gets no row of its own
   * (the task board shows it), but stays attached as the claim of a session open in its worktree.
   */
  async live(repoId?: string, now: Date = this.deps.now()): Promise<LiveView> {
    const { prisma } = this.deps;
    const repoWhere = repoId ? { repoId } : {};
    const [sessions, wip, activeRuns, passingG] = await Promise.all([
      prisma.session.findMany({
        where: { ...repoWhere, status: "open" },
        include: { repo: { select: { name: true } }, machine: MACHINE_NAME },
        orderBy: { startedAt: "asc" },
      }),
      prisma.feature.findMany({
        where: { ...repoWhere, state: { in: ["active", "blocked"] }, claimWorktree: { not: null } },
        include: { repo: { select: { name: true } }, claimMachine: MACHINE_NAME },
        orderBy: { key: "asc" },
      }),
      prisma.verificationRun.findMany({
        where: { ...repoWhere, status: { in: ["queued", "running"] } },
        include: { feature: { select: { key: true } }, machine: MACHINE_NAME },
        orderBy: { queuedAt: "asc" },
      }),
      prisma.feature.groupBy({ by: ["repoId"], where: { ...repoWhere, state: "passing" }, _count: { _all: true } }),
    ]);
    const lastEvents = sessions.length
      ? await prisma.$queryRaw<Array<{ sessionId: string; name: string; at: Date; ok: boolean }>>`
          SELECT DISTINCT ON ("sessionId") "sessionId", "name", "at", "ok"
          FROM "SessionEvent"
          WHERE "sessionId" = ANY(${sessions.map((s) => s.id)})
          ORDER BY "sessionId", "at" DESC, "id" DESC`
      : [];
    const lastBySession = new Map(lastEvents.map((e) => [e.sessionId, e]));
    const keyOf = (rid: string, machineId: string | null, wt: string | null) => JSON.stringify([rid, machineId, wt]);
    const sessionKey = (s: Session) => keyOf(s.repoId, s.machineId, s.worktreePath);
    const claimKey = (f: (typeof wip)[number]) => keyOf(f.repoId, f.claimMachineId, f.claimWorktree);
    const busy = new Set(activeRuns.map((r) => keyOf(r.repoId, r.machineId, r.cwd)));
    const claimBy = new Map(wip.map((f) => [claimKey(f), f]));
    const openKeys = new Set(sessions.map(sessionKey));

    const agents: LiveAgent[] = sessions.map((s) => {
      const ev = lastBySession.get(s.id);
      const f = claimBy.get(sessionKey(s));
      const progress = this.progressOf(f);
      return {
        sessionId: s.id,
        repoId: s.repoId,
        repoName: s.repo.name,
        worktreePath: s.worktreePath,
        machineName: s.machine.name,
        clients: this.connections.clientsOf(s.id),
        branch: s.branch,
        status: liveStatus({
          lastEventAt: ev?.at ?? null,
          lastChangeAt: progress?.changedAt,
          hasActiveRun: busy.has(sessionKey(s)),
          now,
        }),
        claim: f ? { key: f.key, behavior: f.behavior, state: f.state } : null,
        pauseNote: null,
        progress,
        lastEvent: ev ? { name: ev.name, at: ev.at, ok: ev.ok } : null,
        startedAt: s.startedAt,
      };
    });
    for (const f of wip) {
      if (f.state !== "active") continue;
      if (openKeys.has(claimKey(f))) continue;
      agents.push({
        sessionId: null,
        repoId: f.repoId,
        repoName: f.repo.name,
        worktreePath: f.claimWorktree as string,
        machineName: f.claimMachine?.name ?? null,
        clients: [],
        branch: f.claimBranch,
        status: f.pauseNote ? "paused" : "orphaned",
        claim: { key: f.key, behavior: f.behavior, state: f.state },
        pauseNote: f.pauseNote || null,
        progress: this.progressOf(f),
        lastEvent: null,
        startedAt: null,
      });
    }
    const runs: LiveRun[] = activeRuns.map((r) => ({
      id: r.id,
      repoId: r.repoId,
      worktreePath: r.cwd,
      machineName: r.machine.name,
      kind: r.kind,
      command: r.command,
      status: r.status as "queued" | "running",
      elapsedMs: Math.max(0, now.getTime() - (r.startedAt ?? r.queuedAt).getTime()),
      featureKey: r.feature?.key ?? null,
    }));
    const byRepo: Record<string, number> = {};
    for (const g of passingG) byRepo[g.repoId] = g._count._all;
    const total = Object.values(byRepo).reduce((n, c) => n + c, 0);
    return { agents, runs, readyToMerge: { total, byRepo } };
  }

  async features(repoId: string): Promise<FeatureRow[]> {
    const { prisma } = this.deps;
    const rows = await prisma.feature.findMany({
      where: { repoId },
      // Only what FeatureRow.passedRun returns: never the run's stdout/stderr tails (up to 64 KB each).
      include: {
        passedRun: { select: { id: true, commitSha: true, branch: true, diffStat: true } },
        claimMachine: MACHINE_NAME,
      },
      orderBy: { key: "asc" },
    });
    if (rows.length === 0) return [];
    const last = await prisma.$queryRaw<
      Array<{ id: string; featureId: string; status: RunStatus; durationMs: number | null; finishedAt: Date | null }>
    >`
      SELECT DISTINCT ON ("featureId") "id", "featureId", "status", "durationMs", "finishedAt"
      FROM "VerificationRun"
      WHERE "featureId" = ANY(${rows.map((r) => r.id)})
      ORDER BY "featureId", "queuedAt" DESC, "id" DESC`;
    const lastBy = new Map(last.map((r) => [r.featureId, r]));
    return rows.map((f) => {
      const l = lastBy.get(f.id);
      return {
        id: f.id,
        key: f.key,
        behavior: f.behavior,
        description: f.description,
        verification: f.verification,
        state: f.state,
        dependsOn: strings(f.dependsOn),
        requiredSkills: skillKeys(f.requiredSkills),
        claimWorktree: f.claimWorktree,
        machineName: f.claimMachine?.name ?? null,
        claimBranch: f.claimBranch,
        pauseNote: f.pauseNote,
        blockedReason: f.blockedReason,
        progress: this.progressOf(f),
        stale: f.stale,
        regressed: f.regressed,
        verificationEdited: f.verificationEditedAt !== null,
        mergedAt: f.mergedAt,
        lastRun: l ? { id: l.id, status: l.status, durationMs: l.durationMs, finishedAt: l.finishedAt } : null,
        passedRun: f.passedRun
          ? {
              id: f.passedRun.id,
              commitSha: f.passedRun.commitSha,
              branch: f.passedRun.branch,
              diffStat: diffStatOf(f.passedRun.diffStat),
            }
          : null,
      };
    });
  }

  /** Finished runs bucketed by finishedAt UTC day; today = UTC day of `now`; oldest first. */
  async runStats(repoId: string, days: 14 | 30, now: Date = this.deps.now()): Promise<RunStatDay[]> {
    const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const from = new Date(todayStart - (days - 1) * DAY_MS);
    const out: RunStatDay[] = [];
    for (let i = days - 1; i >= 0; i--) out.push({ date: utcDay(new Date(todayStart - i * DAY_MS)), passed: 0, failed: 0 });
    const byDate = new Map(out.map((d) => [d.date, d]));
    const runs = await this.deps.prisma.verificationRun.findMany({
      where: {
        repoId,
        status: { in: ["passed", ...FAILED_STATUSES] },
        finishedAt: { gte: from, lt: new Date(todayStart + DAY_MS) },
      },
      select: { status: true, finishedAt: true },
    });
    for (const r of runs) {
      const bucket = r.finishedAt ? byDate.get(utcDay(r.finishedAt)) : undefined;
      if (!bucket) continue;
      if (r.status === "passed") bucket.passed++;
      else bucket.failed++;
    }
    return out;
  }

  async sessions(repoId: string): Promise<SessionRow[]> {
    const rows = await this.deps.prisma.session.findMany({
      where: { repoId },
      include: { machine: MACHINE_NAME },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    });
    return rows.map(named);
  }

  async session(id: string): Promise<SessionDetail | null> {
    const row = await this.deps.prisma.session.findUnique({
      where: { id },
      include: { events: { orderBy: [{ at: "asc" }, { id: "asc" }] }, machine: MACHINE_NAME },
    });
    return row && named(row);
  }

  async run(id: string): Promise<RunDetail | null> {
    const r = await this.deps.prisma.verificationRun.findUnique({
      where: { id },
      include: { feature: { select: { key: true } }, machine: MACHINE_NAME },
    });
    if (!r) return null;
    const { feature, ...rest } = named(r);
    return { ...rest, featureKey: feature?.key ?? null };
  }

  async featureTimeline(featureId: string): Promise<TimelineEntry[]> {
    const { prisma } = this.deps;
    const f = await prisma.feature.findUnique({ where: { id: featureId }, select: { key: true, repoId: true } });
    if (!f) return [];
    const [events, runs] = await Promise.all([
      prisma.sessionEvent.findMany({
        where: { kind: "state_change", name: { startsWith: `${f.key}: ` }, session: { repoId: f.repoId } },
      }),
      prisma.verificationRun.findMany({ where: { featureId } }),
    ]);
    const out: TimelineEntry[] = [
      ...events.map((e): TimelineEntry => ({ at: e.at, kind: "state_change", label: e.name })),
      ...runs.map(
        (r): TimelineEntry => ({
          at: r.finishedAt ?? r.startedAt ?? r.queuedAt,
          kind: "run",
          label: `${r.kind} run ${r.status}`,
          runId: r.id,
        }),
      ),
    ];
    return out.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  async notes(repoId: string): Promise<RepoNotesView> {
    const n = await this.deps.prisma.repoNotes.findUnique({ where: { repoId } });
    return { knownIssues: strings(n?.knownIssues), nextSteps: strings(n?.nextSteps), updatedAt: n?.updatedAt ?? null };
  }

  decisions(repoId: string): Promise<Decision[]> {
    return this.deps.prisma.decision.findMany({
      where: { repoId },
      orderBy: [{ createdAt: "desc" }, { key: "desc" }],
    });
  }

  agents(repoId: string): Promise<Agent[]> {
    return this.deps.prisma.agent.findMany({ where: { repoId }, orderBy: { key: "asc" } });
  }

  docs(repoId: string): Promise<DocListItem[]> {
    return this.deps.prisma.document.findMany({
      where: { repoId },
      omit: { body: true },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { slug: "asc" }],
    });
  }

  doc(repoId: string, slug: string): Promise<Document | null> {
    return this.deps.prisma.document.findUnique({ where: { repoId_slug: { repoId, slug } } });
  }
}
