import { withDbErrors } from "../db/client.js";
import { OPERATING_RULES, UNMANAGED_RULES } from "../domain/operating-rules.js";
import type { DocKind, FeatureState, RepoStatus, SessionStatus } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import type { Machine } from "../machine/types.js";
import type { CheckCommand } from "../schemas/index.js";
import { budgetSkills, type SkillListing, type SkillSourceListing } from "../skills/catalog.js";
import type { ChecksService } from "./checks.js";
import { isHeldBy, type FeatureService } from "./features.js";
import type { KnowledgeService } from "./knowledge.js";
import type { RepoService } from "./repos.js";
import { skillKeys } from "./required-skills.js";
import type { RunService } from "./runs.js";
import type { SecretService } from "./secrets.js";
import type { SessionService } from "./sessions.js";

export interface ManagedContext {
  managed: true;
  /** OPERATING_RULES; present only when the session was just opened. */
  rules?: string;
  repo: {
    name: string;
    description: string | null;
    status: RepoStatus;
    hardConstraints: string[];
    setupCommand: string | null;
    checkCommands: CheckCommand[];
    mainBranch: string;
    /** Default `requiredSkills` of new features. */
    requiredSkills: string[];
  };
  session: { id: string; worktreePath: string; branch: string | null; startCommit: string; reused: boolean };
  claim: {
    key: string;
    behavior: string;
    /** Markdown: the task's section of the plan. */
    description: string | null;
    verification: string;
    /** Skills to load with `harness_get_skill` in this session before verifying. */
    requiredSkills: string[];
    state: FeatureState;
    pauseNote: string | null;
    blockedReason: string | null;
  } | null;
  queue: Record<FeatureState, number>;
  /** At least one feature and none is not_started/active/blocked. */
  done: boolean;
  activeElsewhere: Array<{ key: string; worktreePath: string; machineName: string | null; branch: string | null; state: FeatureState }>;
  nextReady: Array<{ key: string; behavior: string }>;
  readyToMerge: Array<{ key: string; branch: string | null; commitSha: string; diffStat: unknown }>;
  notes: { knownIssues: string[]; nextSteps: string[] };
  recentDecisions: Array<{ key: string; date: string; title: string }>;
  docs: Array<{ slug: string; kind: DocKind; title: string; trigger: string | null }>;
  agents: Array<{ key: string; role: string; model: string | null; instructions: string }>;
  /** Skills installed on this machine; \`name\` is the key to pass to \`harness_get_skill\`. */
  skills: SkillListing[];
  /** Sources too large to list in `skills`; `harness_search_skills` finds their skills. */
  skillSources: SkillSourceListing[];
  /** The user's secrets this machine can read; `name` is what to pass to `harness_get_secret`. */
  secrets: SecretListing[];
  readiness: { ready: boolean; missing: string[] };
  /** The previous session of this worktree, when it ended unclean or abandoned: what to review. */
  previousSession: PreviousSession | null;
  warnings: string[];
}

export type { SkillListing, SkillSourceListing };

export interface SecretListing {
  name: string;
  description: string;
}

export interface PreviousSession {
  status: SessionStatus;
  summary: string | null;
  forceReason: string | null;
  nextSteps: string[];
  /** The issues its handoff reported (empty for an abandoned session, which never handed off). */
  issues: Array<{ check: string; error: string; why: string; fix: string }>;
}

/** Unregistered repo: no session, but the no-trace rules (UNMANAGED_RULES) still apply (spec §12.3). */
export interface UnmanagedContext {
  managed: false;
  relinkSuggested: boolean;
  rules: string;
  skills: SkillListing[];
  skillSources: SkillSourceListing[];
  secrets: SecretListing[];
}

export type ContextResult = UnmanagedContext | ManagedContext;

const STATES: FeatureState[] = ["not_started", "active", "blocked", "passing", "merged"];

async function installedSkills(deps: HarnessDeps): Promise<SkillListing[]> {
  const rows = await deps.prisma.skill.findMany({ select: { key: true, description: true } });
  return rows.map((r) => ({ name: r.key, description: r.description }));
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function reportIssues(report: unknown): PreviousSession["issues"] {
  if (typeof report !== "object" || report === null) return [];
  const issues = (report as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  const out: PreviousSession["issues"] = [];
  for (const i of issues) {
    if (typeof i !== "object" || i === null) continue;
    const { check, error, why, fix } = i as Record<string, unknown>;
    if (typeof check !== "string") continue;
    out.push({
      check,
      error: typeof error === "string" ? error : "",
      why: typeof why === "string" ? why : "",
      fix: typeof fix === "string" ? fix : "",
    });
  }
  return out;
}

export class ContextService {
  constructor(
    private readonly deps: HarnessDeps,
    private readonly repos: RepoService,
    private readonly sessions: SessionService,
    private readonly knowledge: KnowledgeService,
    private readonly runs: RunService,
    private readonly features: FeatureService,
    private readonly checks: ChecksService,
    private readonly secrets: SecretService,
  ) {}

  /** Empty when they cannot be listed: a problem with secrets must not keep an agent from its work. */
  private async listSecrets(): Promise<SecretListing[]> {
    const all = await this.secrets.list().catch(() => []);
    return all.filter((s) => s.readable).map(({ name, description }) => ({ name, description }));
  }

  getContext(machine: Machine, repoRoot: string): Promise<ContextResult> {
    return withDbErrors(() => this.build(machine, repoRoot), this.deps.databaseUrl);
  }

  private async build(machine: Machine, repoRoot: string): Promise<ContextResult> {
    const { prisma } = this.deps;
    const { info, repo, relinkCandidate } = await this.repos.resolve(machine, repoRoot);
    if (!repo) {
      const [installed, secrets] = await Promise.all([installedSkills(this.deps), this.listSecrets()]);
      return { managed: false, relinkSuggested: relinkCandidate !== null, rules: UNMANAGED_RULES, ...budgetSkills(installed), secrets };
    }

    await this.sessions.sweepDead(repo.id);
    await this.runs.sweepOrphans();
    // Open the session before refreshing git state so automated transitions are attributed to it.
    const { session, reused, previous } = await this.sessions.openOrReuse(repo, info);
    await this.features.refreshGitState(repo, info, session.id);

    const [all, nextReady, passing, notes, decisions, docs, agents, installed, secrets, readiness, mainBranch] = await Promise.all([
      prisma.feature.findMany({
        where: { repoId: repo.id },
        include: { claimMachine: { select: { name: true } } },
        orderBy: { key: "asc" },
      }),
      this.features.list(repo.id, { ready: true }),
      prisma.feature.findMany({
        where: { repoId: repo.id, state: "passing" },
        include: { passedRun: { select: { commitSha: true, diffStat: true, mergeBase: true } } },
        orderBy: { key: "asc" },
      }),
      this.knowledge.getNotes(repo.id),
      this.knowledge.listDecisions(repo.id, 5),
      this.knowledge.listDocs(repo.id),
      this.knowledge.listAgents(repo.id),
      installedSkills(this.deps),
      this.listSecrets(),
      this.checks.quickReadiness(repo),
      this.repos.mainBranch(repo, info),
    ]);

    const queue = Object.fromEntries(STATES.map((s) => [s, 0])) as Record<FeatureState, number>;
    for (const f of all) queue[f.state]++;
    const done = all.length > 0 && queue.not_started + queue.active + queue.blocked === 0;

    const held = (f: (typeof all)[number]) => f.state === "active" || f.state === "blocked";
    const mine = all.find((f) => held(f) && isHeldBy(f, info)) ?? null;

    const repoSkills = skillKeys(repo.requiredSkills);
    const claimSkills = skillKeys(mine?.requiredSkills);

    const warnings: string[] = [];
    let previousSession: PreviousSession | null = null;
    if (previous && (previous.status === "unclean" || previous.status === "abandoned")) {
      const issues = reportIssues(previous.handoffReport);
      const notesObj = typeof previous.notes === "object" && previous.notes !== null ? (previous.notes as Record<string, unknown>) : {};
      previousSession = {
        status: previous.status,
        summary: previous.summary,
        forceReason: previous.forceReason,
        nextSteps: strings(notesObj.nextSteps),
        issues,
      };
      const checks = [...new Set(issues.map((i) => i.check))];
      warnings.push(
        `Previous session in this worktree ended ${previous.status}` +
          (checks.length ? ` (issues: ${checks.join(", ")})` : "") +
          `. Review previousSession before continuing.`,
      );
      if (previous.status === "abandoned" && mine) {
        warnings.push(
          `Claim ${mine.key} was inherited from an abandoned session. Read its pauseNote, then verify it or release it.`,
        );
      }
    }
    for (const f of passing) {
      if (f.regressed) warnings.push(`${f.key} regressed: its verification fails again. Re-verify it and fix before merging.`);
      if (f.stale) warnings.push(`${f.key} is stale: the branch changed since it last passed. Re-run verification before merging.`);
      if (f.passedRun?.mergeBase != null && f.passedRun.mergeBase === f.passedRun.commitSha) {
        warnings.push(
          `${f.key} passed with no changes vs ${mainBranch}: the verification may not test the behaviour. ` +
            "Review it, then harness_mark_merged or harness_reopen_feature.",
        );
      }
    }

    return {
      managed: true,
      ...(reused ? {} : { rules: OPERATING_RULES }),
      repo: {
        name: repo.name,
        description: repo.description,
        status: repo.status,
        hardConstraints: strings(repo.hardConstraints),
        setupCommand: repo.setupCommand,
        checkCommands: Array.isArray(repo.checkCommands) ? (repo.checkCommands as CheckCommand[]) : [],
        mainBranch,
        requiredSkills: repoSkills,
      },
      session: {
        id: session.id,
        worktreePath: session.worktreePath,
        branch: info.branch,
        startCommit: session.startCommit,
        reused,
      },
      claim: mine && {
        key: mine.key,
        behavior: mine.behavior,
        description: mine.description,
        verification: mine.verification,
        requiredSkills: claimSkills,
        state: mine.state,
        pauseNote: mine.pauseNote,
        blockedReason: mine.blockedReason,
      },
      queue,
      done,
      // Unclaimed blocked tasks (created blocked, or whose worktree vanished) are nobody's work in progress.
      activeElsewhere: all.flatMap((f) =>
        held(f) && f.claimWorktree !== null && !isHeldBy(f, info)
          ? [{ key: f.key, worktreePath: f.claimWorktree, machineName: f.claimMachine?.name ?? null, branch: f.claimBranch, state: f.state }]
          : [],
      ),
      nextReady: nextReady.slice(0, 5).map((f) => ({ key: f.key, behavior: f.behavior })),
      readyToMerge: passing.map((f) => ({
        key: f.key,
        branch: f.claimBranch,
        commitSha: f.passedRun?.commitSha ?? "",
        diffStat: f.passedRun?.diffStat ?? null,
      })),
      notes: { knownIssues: strings(notes.knownIssues), nextSteps: strings(notes.nextSteps) },
      recentDecisions: decisions.map((d) => ({ key: d.key, date: d.date, title: d.title })),
      docs: docs.map((d) => ({ slug: d.slug, kind: d.kind, title: d.title, trigger: d.trigger })),
      agents: agents.map((a) => ({ key: a.key, role: a.role, model: a.model, instructions: a.instructions })),
      ...budgetSkills(installed, [...repoSkills, ...claimSkills]),
      secrets,
      readiness,
      previousSession,
      warnings,
    };
  }
}
