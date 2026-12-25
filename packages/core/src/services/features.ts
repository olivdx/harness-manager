import { HarnessError } from "../errors.js";
import type { Feature, FeatureState, Prisma, Repo, RunStatus, Session, VerificationRun } from "../generated/prisma/client.js";
import { assertEditable, assertMeaningfulVerification, assertNoDependencyCycle } from "../domain/rules.js";
import type { HarnessDeps } from "../harness.js";
import type { Checkout, Machine, MachineOps } from "../machine/types.js";
import type { FeatureInput } from "../schemas/index.js";
import { isUniqueViolation } from "./db-errors.js";
import { recordEvent } from "./events.js";
import type { RepoService } from "./repos.js";
import { assertInstalled, checkLoaded, skillKeys } from "./required-skills.js";
import { whileNotRevoked } from "./revocation.js";
import { RunService, type RunView } from "./runs.js";

export type FeatureView = Feature & {
  ready: boolean;
  lastRun: { id: string; status: RunStatus; finishedAt: Date | null; commitSha: string } | null;
};

/** Nobody holds the task any more. */
const NO_HOLDER = { claimMachineId: null, claimWorktree: null, claimBranch: null, claimedAt: null } as const;
export const CLEAR_CLAIM = { ...NO_HOLDER, pauseNote: null, blockedReason: null } as const;

/** The claim columns of this worktree. The same path on another machine is another worktree. */
export function holderOf(info: Checkout): { claimMachineId: string; claimWorktree: string } {
  return { claimMachineId: info.machine.id, claimWorktree: info.worktreePath };
}

/** True when this worktree holds the task's claim. */
export function isHeldBy(f: Pick<Feature, "claimMachineId" | "claimWorktree">, info: Checkout): boolean {
  return f.claimMachineId === info.machine.id && f.claimWorktree === info.worktreePath;
}

function deps_(f: Feature): string[] {
  return Array.isArray(f.dependsOn) ? (f.dependsOn as string[]) : [];
}

/** A blank description is stored as none. */
function descriptionOf(text: string | undefined): string | null {
  return text?.trim() ? text : null;
}

const NOT_COUNTED = "The code changed while the verification ran, so the result was not counted. Verify again.";

export class FeatureService {
  constructor(
    private readonly deps: HarnessDeps,
    // Used by verify/applyVerifyResult (next task).
    protected readonly runs: RunService,
    private readonly repos: RepoService,
  ) {}

  private async transition(
    session: Session,
    key: string,
    from: string,
    to: string,
    input?: unknown,
  ): Promise<void> {
    await recordEvent(this.deps.prisma, session.id, {
      kind: "state_change",
      name: `${key}: ${from}→${to}`,
      input,
      ok: true,
    });
  }

  private async mustGet(repoId: string, key: string): Promise<Feature> {
    const f = await this.deps.prisma.feature.findUnique({ where: { repoId_key: { repoId, key } } });
    if (!f) {
      throw new HarnessError({
        code: "NOT_FOUND",
        error: `Feature ${key} does not exist.`,
        why: "No feature with that key is registered for this repo.",
        fix: "Call harness_list_features to see the available keys, or create it with harness_upsert_feature.",
      });
    }
    return f;
  }

  /** Where the task's claim is, for a message read on `info`'s machine; null when nobody holds it. */
  private async holderName(f: Feature, info: Checkout): Promise<string | null> {
    if (f.claimWorktree === null || f.claimMachineId === null || f.claimMachineId === info.machine.id) return f.claimWorktree;
    const machine = await this.deps.prisma.machine.findUnique({ where: { id: f.claimMachineId }, select: { name: true } });
    return `${f.claimWorktree} on ${machine?.name ?? f.claimMachineId}`;
  }

  async upsert(repo: Repo, session: Session, input: FeatureInput): Promise<Feature> {
    const { prisma } = this.deps;
    assertMeaningfulVerification(input.verification);
    const all = await prisma.feature.findMany({ where: { repoId: repo.id } });
    const existing = all.find((f) => f.key === input.key) ?? null;
    const dependsOn = input.dependsOn ?? (existing ? deps_(existing) : []);
    const known = new Set(all.map((f) => f.key));
    for (const dep of dependsOn) {
      if (!known.has(dep)) {
        throw new HarnessError({
          code: "NOT_FOUND",
          error: `Dependency ${dep} of ${input.key} does not exist.`,
          why: "A feature can only depend on features that are already registered.",
          fix: `Create ${dep} first, or remove it from dependsOn.`,
        });
      }
    }
    assertNoDependencyCycle(
      all.map((f) => ({ key: f.key, dependsOn: deps_(f) })),
      input.key,
      dependsOn,
    );

    const storedSkills = skillKeys(existing?.requiredSkills);
    await assertInstalled(
      prisma,
      skillKeys(input.requiredSkills).filter((k) => !storedSkills.includes(k)),
    );

    if (!existing) {
      const state: FeatureState = input.state ?? "not_started";
      const created = await prisma.feature.create({
        data: {
          repoId: repo.id,
          key: input.key,
          behavior: input.behavior,
          description: descriptionOf(input.description),
          verification: input.verification,
          timeoutSec: input.timeoutSec ?? null,
          exclusive: input.exclusive ?? false,
          dependsOn: dependsOn as Prisma.InputJsonValue,
          requiredSkills: skillKeys(input.requiredSkills ?? repo.requiredSkills),
          state,
          blockedReason: state === "blocked" ? (input.blockedReason ?? null) : null,
          // Spec §8: set only when the verification is edited after creation (R3 dashboard flag).
          verificationEditedAt: null,
        },
      });
      await this.transition(session, input.key, "∅", state, { created: true });
      return created;
    }

    return this.applyEdit(existing, input, session, 1);
  }

  /** Guarded edit: the write only lands while the row is still in the state the edit was validated against. */
  private async applyEdit(existing: Feature, input: FeatureInput, session: Session, attempt: number): Promise<Feature> {
    const { prisma, now } = this.deps;
    assertEditable(existing, input.verification);
    const dependsOn = input.dependsOn ?? deps_(existing);
    const verificationChanged = existing.verification !== input.verification;
    const storedSkills = skillKeys(existing.requiredSkills);
    const requiredSkills = input.requiredSkills === undefined ? undefined : skillKeys(input.requiredSkills);
    const skillsChanged = requiredSkills !== undefined && JSON.stringify(requiredSkills) !== JSON.stringify(storedSkills);
    const { count } = await prisma.feature.updateMany({
      where: { id: existing.id, state: existing.state },
      data: {
        behavior: input.behavior,
        ...(input.description !== undefined ? { description: descriptionOf(input.description) } : {}),
        verification: input.verification,
        dependsOn: dependsOn as Prisma.InputJsonValue,
        ...(requiredSkills !== undefined ? { requiredSkills } : {}),
        ...(input.timeoutSec !== undefined ? { timeoutSec: input.timeoutSec } : {}),
        ...(input.exclusive !== undefined ? { exclusive: input.exclusive } : {}),
        ...(existing.state === "blocked" && input.blockedReason ? { blockedReason: input.blockedReason } : {}),
        ...(verificationChanged ? { verificationEditedAt: now() } : {}),
      },
    });
    if (count === 0) {
      if (attempt >= 3) {
        throw new HarnessError({
          code: "INVALID_STATE",
          error: `${existing.key} keeps changing state while it is being edited.`,
          why: "Concurrent claims or transitions prevented the edit from landing.",
          fix: "Retry the edit in a moment.",
        });
      }
      const fresh = await prisma.feature.findUniqueOrThrow({ where: { id: existing.id } });
      return this.applyEdit(fresh, input, session, attempt + 1);
    }
    if (verificationChanged) {
      await this.transition(session, input.key, existing.state, existing.state, { verificationEdited: true });
    }
    if (skillsChanged) {
      await this.transition(session, input.key, existing.state, existing.state, { requiredSkillsEdited: true });
    }
    return prisma.feature.findUniqueOrThrow({ where: { id: existing.id } });
  }

  async list(repoId: string, filter?: { state?: FeatureState; ready?: boolean }): Promise<FeatureView[]> {
    const { prisma } = this.deps;
    const repo = await prisma.repo.findUnique({ where: { id: repoId } });
    const all = await prisma.feature.findMany({ where: { repoId }, orderBy: { key: "asc" } });
    const merged = new Set(all.filter((f) => f.state === "merged").map((f) => f.key));
    const runs = await prisma.verificationRun.findMany({
      where: { repoId, kind: "feature", featureId: { in: all.map((f) => f.id) } },
      orderBy: { queuedAt: "desc" },
      select: { id: true, featureId: true, status: true, finishedAt: true, commitSha: true },
    });
    const latest = new Map<string, FeatureView["lastRun"]>();
    for (const r of runs) {
      if (r.featureId && !latest.has(r.featureId)) {
        latest.set(r.featureId, { id: r.id, status: r.status, finishedAt: r.finishedAt, commitSha: r.commitSha });
      }
    }
    const views = all.map<FeatureView>((f) => ({
      ...f,
      ready: repo?.status === "ready" && f.state === "not_started" && deps_(f).every((d) => merged.has(d)),
      lastRun: latest.get(f.id) ?? null,
    }));
    return views.filter(
      (v) => (filter?.state === undefined || v.state === filter.state) && (filter?.ready === undefined || v.ready === filter.ready),
    );
  }

  async claim(repo: Repo, info: Checkout, session: Session, key?: string): Promise<Feature> {
    const { prisma, now } = this.deps;
    const fresh = await prisma.repo.findUnique({ where: { id: repo.id } });
    if (fresh?.status !== "ready") {
      throw new HarnessError({
        code: "NOT_READY",
        error: "The repo is not ready; tasks cannot be claimed yet.",
        why: "Claims are only allowed once the repo's setup and baseline checks have passed (status ready).",
        fix:
          "Run harness_check_readiness and fix what it reports (check commands via harness_update_config, " +
          "features via harness_upsert_feature) until it reports ready, then retry the claim.",
      });
    }
    const main = await this.repos.mainBranch(repo, info);
    // A new task branch always starts at main, never at the tip of another (unmerged) task.
    const newBranch = (k: string) => `git switch -c feat/${k}-<slug> ${main}`;
    const branch = info.branch;
    if (branch === null) {
      throw new HarnessError({
        code: "DETACHED_HEAD",
        error: "HEAD is detached; there is no branch to claim a task on.",
        why: "A claim is tied to the branch the work will be merged from.",
        fix: `Create a branch first: ${newBranch(key ?? "<key>")}`,
      });
    }
    if (branch === main) {
      throw new HarnessError({
        code: "ON_MAIN_BRANCH",
        error: `This worktree is on the main branch (${main}); tasks cannot be claimed here.`,
        why: "Work on the main branch cannot be isolated from other agents.",
        fix: `Create a task branch in a worktree first: ${newBranch(key ?? "<key>")}, then claim again.`,
      });
    }
    const unmerged = await this.unmergedOnBranch(repo.id, info, branch, main);
    if (unmerged) {
      throw new HarnessError({
        code: "BRANCH_HAS_UNMERGED_TASK",
        error: `Branch ${branch} still carries ${unmerged.key}, which passed but is not merged.`,
        why: "Starting another task on top of it would mix two tasks in one merge.",
        fix: `Merge ${unmerged.claimBranch ?? branch} and call harness_mark_merged for ${unmerged.key}, or start a new branch from ${main}: ${newBranch("<key>")}`,
      });
    }
    const held = await prisma.feature.findFirst({
      where: { repoId: repo.id, ...holderOf(info), state: { in: ["active", "blocked"] } },
    });
    if (held) throw wipLimit(held, info, main);

    if (key !== undefined) {
      const f = await this.mustGet(repo.id, key);
      if (f.state !== "not_started") {
        if (f.state === "active") {
          throw new HarnessError({
            code: "TASK_TAKEN",
            error: `${key} is already active (claimed by ${(await this.holderName(f, info)) ?? "another worktree"}).`,
            why: "Only one worktree can work on a task at a time.",
            fix: "Call harness_claim_task without a key to take the next ready task.",
          });
        }
        throw new HarnessError({
          code: "TASK_NOT_CLAIMABLE",
          error: `${key} is ${f.state}; only not_started tasks can be claimed.`,
          why: "Tasks that are blocked, passing or merged are not up for grabs.",
          fix: "Call harness_list_features and pick a not_started task whose dependencies are merged.",
        });
      }
      const merged = await prisma.feature.findMany({
        where: { repoId: repo.id, key: { in: deps_(f) }, state: "merged" },
        select: { key: true },
      });
      const missing = deps_(f).filter((d) => !merged.some((m) => m.key === d));
      if (missing.length > 0) {
        throw new HarnessError({
          code: "DEPENDENCIES_NOT_MERGED",
          error: `${key} depends on ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not merged yet.`,
          why: "A task may only start once everything it depends on is merged.",
          fix: "Claim a different ready task (harness_claim_task without a key) or wait for the dependencies to merge.",
        });
      }
      const won = await this.tryClaim(f, info, branch, now());
      if (!won) {
        throw new HarnessError({
          code: "TASK_TAKEN",
          error: `${key} was claimed by someone else just now.`,
          why: "Another worktree won the race for this task.",
          fix: "Call harness_claim_task without a key to take the next ready task.",
        });
      }
      return this.finishClaim(session, won, info, branch);
    }

    const candidates = await this.list(repo.id, { ready: true });
    for (const c of candidates) {
      const won = await this.tryClaim(c, info, branch, now());
      if (won) return this.finishClaim(session, won, info, branch);
    }
    throw new HarnessError({
      code: "TASK_NOT_CLAIMABLE",
      error: "No task is ready to claim.",
      why: "Every task is already claimed, blocked, finished, or waiting on unmerged dependencies.",
      fix: "Wait for running tasks to merge, or call harness_list_features to see what is pending.",
    });
  }

  /**
   * A passing task whose work this branch carries: claimed on this branch, or its passed commit is in
   * HEAD without being in main yet (the branch was created from the unmerged task's tip).
   */
  private async unmergedOnBranch(repoId: string, info: Checkout, branch: string, main: string): Promise<Feature | null> {
    const passing = await this.deps.prisma.feature.findMany({
      where: { repoId, state: "passing" },
      include: { passedRun: { select: { commitSha: true } } },
      orderBy: { key: "asc" },
    });
    const sameBranch = passing.find((f) => f.claimBranch === branch);
    if (sameBranch) return sameBranch;
    const { ops } = info.machine;
    for (const f of passing) {
      const sha = f.passedRun?.commitSha;
      if (!sha) continue;
      if ((await ops.isAncestor(info.worktreePath, sha, "HEAD")) && !(await ops.isAncestor(info.worktreePath, sha, main))) return f;
    }
    return null;
  }

  /** Conditional claim; resolves to the claimed feature, or null when someone else won it. A revoked machine cannot claim. */
  private async tryClaim(f: Feature, info: Checkout, branch: string, at: Date): Promise<Feature | null> {
    const { prisma } = this.deps;
    try {
      const { count } = await whileNotRevoked(prisma, info.machine.id, (tx) =>
        tx.feature.updateMany({
          where: { id: f.id, state: "not_started" },
          data: {
            state: "active",
            ...holderOf(info),
            claimBranch: branch,
            claimedAt: at,
            pauseNote: null,
          },
        }),
      );
      if (count === 0) return null;
    } catch (e) {
      if (isUniqueViolation(e, "claimWorktree")) {
        throw new HarnessError({
          code: "WIP_LIMIT",
          error: `This worktree already holds an active task (${info.worktreePath}).`,
          why: "WIP=1 per worktree: a concurrent claim from this worktree won first.",
          fix: "Finish or release the task you hold (harness_release_task), then claim again.",
        });
      }
      throw e;
    }
    return prisma.feature.findUniqueOrThrow({ where: { id: f.id } });
  }

  private async finishClaim(session: Session, f: Feature, info: Checkout, branch: string): Promise<Feature> {
    await this.transition(session, f.key, "not_started", "active", { worktree: info.worktreePath, branch });
    return f;
  }

  async release(
    repo: Repo,
    info: Checkout,
    session: Session,
    key: string,
    to: "not_started" | "blocked",
    reason: string,
  ): Promise<Feature> {
    const { prisma } = this.deps;
    const f = await this.mustGet(repo.id, key);
    if (f.state !== "active" && f.state !== "blocked") {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `${key} is ${f.state}; only active or blocked tasks can be released.`,
        why: "Release gives back a task that is currently held by a worktree.",
        fix: "Use harness_reopen_feature for passing/merged tasks, or claim it if it is not_started.",
      });
    }
    const unclaimedBlocked = f.state === "blocked" && f.claimWorktree === null;
    if (!unclaimedBlocked && !isHeldBy(f, info)) {
      const holder = await this.holderName(f, info);
      throw new HarnessError({
        code: "INVALID_STATE",
        error: holder
          ? `${key} is held by ${holder}, not by this worktree.`
          : `${key} is ${f.state} but not claimed by any worktree.`,
        why: holder ? "Only the worktree that holds a claim may release it." : "There is no claim to release.",
        fix: holder ? `Run the release from ${holder}.` : "Ask the user to reset the feature, or claim it first.",
      });
    }
    const data: Prisma.FeatureUncheckedUpdateManyInput =
      to === "blocked" ? { state: "blocked", blockedReason: reason } : { state: "not_started", ...CLEAR_CLAIM };
    const { count } = await prisma.feature.updateMany({
      where: { id: f.id, state: f.state, claimMachineId: f.claimMachineId, claimWorktree: f.claimWorktree },
      data,
    });
    if (count === 0) return this.release(repo, info, session, key, to, reason);
    await this.transition(session, key, f.state, to, { reason, worktree: info.worktreePath });
    return prisma.feature.findUniqueOrThrow({ where: { id: f.id } });
  }

  async reopen(repo: Repo, session: Session, key: string, reason: string): Promise<Feature> {
    const { prisma } = this.deps;
    if (!reason || reason.trim() === "") {
      throw new HarnessError({
        code: "VALIDATION",
        error: "A reason is required to reopen a task.",
        why: "Reopening discards a passing/merged result; the audit trail must say why.",
        fix: "Pass a non-empty reason describing what regressed or was missed.",
      });
    }
    const f = await this.mustGet(repo.id, key);
    if (f.state !== "passing" && f.state !== "merged") {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `${key} is ${f.state}; only passing or merged tasks can be reopened.`,
        why: "Reopen resets a finished task back to not_started.",
        fix: "Use harness_release_task for active/blocked tasks.",
      });
    }
    const { count } = await prisma.feature.updateMany({
      where: { id: f.id, state: f.state },
      data: {
        state: "not_started",
        passedRunId: null,
        stale: false,
        regressed: false,
        mergedAt: null,
        ...CLEAR_CLAIM,
      },
    });
    if (count === 0) return this.reopen(repo, session, key, reason);
    await this.transition(session, key, f.state, "not_started", { reason });
    return prisma.feature.findUniqueOrThrow({ where: { id: f.id } });
  }

  async markMerged(repo: Repo, session: Session, key: string): Promise<Feature> {
    const { prisma, now } = this.deps;
    const f = await this.mustGet(repo.id, key);
    if (f.state !== "passing") {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `${key} is ${f.state}; only passing tasks can be marked merged.`,
        why: "A task must pass server-side verification before its merge is recorded.",
        fix: "Run harness_verify_feature until the task is passing, then merge and mark it merged.",
      });
    }
    const { count } = await prisma.feature.updateMany({
      where: { id: f.id, state: "passing" },
      data: {
        state: "merged",
        mergedAt: now(),
        ...NO_HOLDER,
        pauseNote: null,
        stale: false,
        regressed: false,
      },
    });
    if (count === 0) return this.markMerged(repo, session, key);
    await this.transition(session, key, "passing", "merged");
    return prisma.feature.findUniqueOrThrow({ where: { id: f.id } });
  }

  async verify(
    repo: Repo,
    info: Checkout,
    session: Session,
    key: string,
    waitSec = 120,
  ): Promise<{ run: RunView; feature: Feature; warnings: string[] }> {
    const f = await this.mustGet(repo.id, key);
    if (
      (f.state === "active" || f.state === "passing") &&
      isHeldBy(f, info) &&
      f.claimBranch !== null &&
      info.branch !== f.claimBranch
    ) {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `${key} was claimed on branch ${f.claimBranch}, but this worktree is on ${info.branch ?? "a detached HEAD"}.`,
        why: "Verifying here would run the task's check against different code than the task was claimed on.",
        fix: `Switch back with \`git switch ${f.claimBranch}\` in ${f.claimWorktree}, then verify.`,
      });
    }
    if ((f.state !== "active" && f.state !== "passing") || !isHeldBy(f, info)) {
      throw await this.cannotVerify(repo, info, f);
    }
    const warnings = f.state === "active" ? await this.requireSkillsLoaded(f, info, session) : [];
    const runId = await this.runs.start({
      kind: "feature",
      repo,
      sessionId: session.id,
      machine: info.machine,
      worktreePath: info.worktreePath,
      command: f.verification,
      timeoutSec: RunService.timeoutFor(f),
      exclusive: f.exclusive,
      featureId: f.id,
      onFinished: (run) => this.applyVerifyResult(f.id, run, info.machine),
    });
    const run = await this.runs.wait(runId, waitSec);
    if (run.headMoved) warnings.push(NOT_COUNTED);
    return { run, feature: await this.deps.prisma.feature.findUniqueOrThrow({ where: { id: f.id } }), warnings };
  }

  /**
   * Refuses until every required skill was loaded in this session: a new session may be another agent.
   * Returns a warning for each one that is no longer installed, since nobody could load it.
   */
  private async requireSkillsLoaded(f: Feature, info: Checkout, session: Session): Promise<string[]> {
    const { missing, uninstalled } = await checkLoaded(this.deps.prisma, session.id, skillKeys(f.requiredSkills));
    if (missing.length > 0) {
      throw new HarnessError({
        code: "SKILLS_NOT_LOADED",
        error: `${f.key} requires skills that were not loaded in this session: ${missing.join(", ")}.`,
        why: "The task's requiredSkills say how its work must be done, so they are loaded before it is verified.",
        fix:
          `Call harness_get_skill for each of: ${missing.join(", ")}. Pass repoRoot "${info.worktreePath}" ` +
          "so the call is recorded in this session, follow the skills, then verify again.",
      });
    }
    return uninstalled.map((k) => `Required skill ${k} is not installed any more; it was not checked.`);
  }

  /** The refusal for a verify outside an active/passing claim of this worktree, naming the task's real state. */
  private async cannotVerify(repo: Repo, info: Checkout, f: Feature): Promise<HarnessError> {
    const holder = isHeldBy(f, info) ? null : await this.holderName(f, info);
    const why = "Only the worktree that holds a task can verify it, so the result is for the code you are actually working on.";
    if (holder !== null) {
      return new HarnessError({
        code: "INVALID_STATE",
        error: `${f.key} is held by ${holder}, not by this worktree.`,
        why,
        fix: `Run harness_verify_feature from ${holder}.`,
      });
    }
    if (f.state === "blocked") {
      const main = await this.repos.mainBranch(repo, info);
      return new HarnessError({
        code: "INVALID_STATE",
        error: `${f.key} is blocked${f.blockedReason ? ` (${f.blockedReason})` : ""}; a blocked task is not verified.`,
        why: "A blocked task waits on something outside the code; verifying it cannot move it forward.",
        fix:
          `Resolve the blocker, then release ${f.key} to not_started with harness_release_task and claim it again; ` +
          `or open a new worktree (and branch from ${main}) for another task.`,
      });
    }
    if (f.state === "merged") {
      return new HarnessError({
        code: "INVALID_STATE",
        error: `${f.key} is already merged; there is nothing to verify.`,
        why: "A merged task is finished.",
        fix: `Claim the next task with harness_claim_task, or call harness_reopen_feature for ${f.key} with a reason if it regressed.`,
      });
    }
    return new HarnessError({
      code: "INVALID_STATE",
      error: `${f.key} is ${f.state} and is not claimed by this worktree.`,
      why,
      fix: `Claim the task first (harness_claim_task ${f.key}), then verify it.`,
    });
  }

  /**
   * Server-side promotion. Runs inside RunService's onFinished; never throws for expected conditions.
   * A result only counts when it belongs to the current claim: same command, branch, machine and worktree, and
   * queued after the claim (active) or after the pass it would supersede (passing). It never counts,
   * pass or fail, when the branch or commit changed meanwhile: nobody knows which code it judged.
   * `machine` ran it.
   */
  async applyVerifyResult(featureId: string, run: VerificationRun, machine: Machine): Promise<void> {
    if (run.headMoved) return;
    const { prisma } = this.deps;
    const f = await prisma.feature.findUnique({ where: { id: featureId }, include: { passedRun: { select: { queuedAt: true } } } });
    if (!f) return;
    if (run.command !== f.verification || run.branch !== f.claimBranch) return;
    if (run.machineId !== f.claimMachineId || run.cwd !== f.claimWorktree) return;
    const clean = run.status === "passed" && !run.dirty;

    if (f.state === "active" && clean) {
      if (f.claimedAt === null || run.queuedAt < f.claimedAt) return;
      await this.recordPass(f, run, machine.ops);
      const { count } = await prisma.feature.updateMany({
        where: { id: f.id, state: "active", claimMachineId: run.machineId, claimWorktree: run.cwd, claimedAt: f.claimedAt },
        data: { state: "passing", passedRunId: run.id, stale: false, regressed: false },
      });
      if (count > 0 && run.sessionId) {
        await recordEvent(prisma, run.sessionId, { kind: "state_change", name: `${f.key}: active→passing`, ok: true });
      }
      return;
    }
    if (f.state === "passing") {
      // Verifies of one worktree can finish out of order: ignore anything older than the current pass.
      if (f.passedRun && run.queuedAt < f.passedRun.queuedAt) return;
      const where = { id: f.id, state: "passing" as const, passedRunId: f.passedRunId };
      if (run.status === "failed" || run.status === "timed_out") {
        await prisma.feature.updateMany({ where, data: { regressed: true } });
      } else if (clean) {
        // A clean re-pass supersedes the earlier one: it is the commit the pass now refers to.
        await this.recordPass(f, run, machine.ops);
        await prisma.feature.updateMany({ where, data: { passedRunId: run.id, stale: false, regressed: false } });
      }
    }
  }

  /** Stores the merge-base and diff stat against main on the run row; git failures leave them empty. */
  private async recordPass(f: Feature, run: VerificationRun, ops: MachineOps): Promise<void> {
    const { prisma } = this.deps;
    try {
      const repo = await prisma.repo.findUniqueOrThrow({ where: { id: f.repoId } });
      const main = await ops.detectMainBranch(run.cwd, repo.mainBranch);
      const base = await ops.mergeBase(run.cwd, main, run.commitSha);
      if (base === null) return;
      const stat = await ops.diffStat(run.cwd, base, run.commitSha);
      await prisma.verificationRun.update({ where: { id: run.id }, data: { mergeBase: base, diffStat: stat } });
    } catch {
      // Best effort: the promotion itself must not depend on the diff summary.
    }
  }

  /**
   * R12: detect vanished worktrees, merges and stale passes. The rows are read once and the git checks
   * take time, so every write is guarded by the snapshot it was decided on (claim or pass identity):
   * a claim or pass that changed meanwhile is left alone. Worktrees are looked at only for claims of
   * the calling machine: the others' paths mean nothing here. A commit this machine lacks proves nothing.
   */
  async refreshGitState(repo: Repo, info: Checkout, sessionId?: string): Promise<void> {
    const { prisma, now } = this.deps;
    const { ops } = info.machine;
    const main = await this.repos.mainBranch(repo, info);
    const features = await prisma.feature.findMany({
      where: { repoId: repo.id, state: { in: ["active", "blocked", "passing"] } },
      include: { passedRun: { select: { commitSha: true, mergeBase: true } } },
    });
    const note = async (key: string, from: string, to: string) => {
      if (sessionId) await recordEvent(prisma, sessionId, { kind: "state_change", name: `${key}: ${from}→${to}`, ok: true });
    };
    for (const f of features) {
      try {
        const wt = f.claimMachineId === info.machine.id ? f.claimWorktree : null;
        if (f.state === "active" || f.state === "blocked") {
          if (wt !== null && !(await ops.worktreeExists(wt))) {
            const sameClaim = { id: f.id, state: f.state, claimMachineId: f.claimMachineId, claimWorktree: wt, claimedAt: f.claimedAt };
            if (f.state === "blocked") {
              // The blocker is the user's signal: keep it blocked (reason and note too), only drop the dead claim.
              const { count } = await prisma.feature.updateMany({
                where: sameClaim,
                data: NO_HOLDER,
              });
              if (count > 0 && sessionId) {
                await recordEvent(prisma, sessionId, {
                  kind: "state_change",
                  name: `${f.key}: blocked→blocked`,
                  input: { claimCleared: true, worktree: wt },
                  ok: true,
                });
              }
            } else {
              const { count } = await prisma.feature.updateMany({
                where: sameClaim,
                data: { state: "not_started", ...CLEAR_CLAIM },
              });
              if (count > 0) await note(f.key, f.state, "not_started");
            }
          }
          continue;
        }
        const sha = f.passedRun?.commitSha;
        if (!sha) continue;
        const samePass = { id: f.id, state: "passing" as const, passedRunId: f.passedRunId };
        // A pass whose commit was already on main at pass time changed nothing: the user decides (I10).
        const zeroChange = f.passedRun?.mergeBase != null && f.passedRun.mergeBase === sha;
        if (!zeroChange && (await ops.isAncestor(info.worktreePath, sha, main))) {
          const { count } = await prisma.feature.updateMany({
            where: samePass,
            data: { state: "merged", mergedAt: now(), ...CLEAR_CLAIM, stale: false, regressed: false },
          });
          if (count > 0) await note(f.key, "passing", "merged");
          continue;
        }
        if (wt === null || !(await ops.worktreeExists(wt)) || (await ops.currentBranch(wt)) !== f.claimBranch) continue;
        const stale = (await ops.headOf(wt)) !== sha;
        if (stale !== f.stale) {
          await prisma.feature.updateMany({ where: samePass, data: { stale } });
        }
      } catch {
        // One feature's git trouble (e.g. a deleted branch) must not abort the refresh.
      }
    }
  }
}

function wipLimit(held: Feature, info: Checkout, main: string): HarnessError {
  return new HarnessError({
    code: "WIP_LIMIT",
    error: `This worktree already holds ${held.key} (${held.state}).`,
    why: `WIP=1 per worktree (${info.worktreePath}); a second task cannot be claimed.`,
    fix:
      held.state === "blocked"
        ? `this worktree holds blocked task ${held.key}; open a new worktree (and branch from ${main}) for the next task, ` +
          `or release ${held.key} to not_started once the blocker is resolved`
        : `Finish ${held.key}, or release it with harness_release_task, then claim again.`,
  });
}
