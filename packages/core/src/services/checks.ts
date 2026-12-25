import { HarnessError } from "../errors.js";
import {
  DEFAULT_DEBUG_PATTERNS,
  DEFAULT_TRACE_COMMIT_PATTERNS,
  DEFAULT_TRACE_FILE_GLOBS,
  findDebugLines,
  findTraceCommits,
  findTraceFiles,
  type DebugPattern,
} from "../domain/scan.js";
import { assertMeaningfulVerification } from "../domain/rules.js";
import type { Repo, Session } from "../generated/prisma/client.js";
import { GitCommandError } from "../git/git.js";
import {
  addedLines,
  commitMessages,
  headOf,
  isDirty,
  isAncestor,
  mergeBase,
  resolveMain,
  trackedFiles,
  type WorktreeInfo,
} from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import { lastLines } from "../runner/exec.js";
import { DebugPatternSchema, TraceGuardSchema, type CheckCommand, type HandoffInput } from "../schemas/index.js";
import { recordEvent } from "./events.js";
import type { FeatureService } from "./features.js";
import type { RepoService } from "./repos.js";
import { RunService } from "./runs.js";
import type { SessionService } from "./sessions.js";

export type IssueCheck =
  | "setup"
  | "checks"
  | "features"
  | "clean_tree"
  | "claim"
  | "stale"
  | "debug"
  | "trace_files"
  | "trace_commits";

export interface Issue {
  check: IssueCheck;
  error: string;
  why: string;
  fix: string;
}

const MIN_FEATURES = 3;
const MAX_EXAMPLES = 10;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseCheckCommands(v: unknown): CheckCommand[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (c): c is CheckCommand => isRecord(c) && typeof c.name === "string" && typeof c.command === "string" && c.command.trim() !== "",
  );
}

// Stored config is validated on write; these re-check it with the same schemas so a row written
// before that validation (or by hand) falls back to the defaults instead of disabling a guard.
function parseDebugPatterns(v: unknown): DebugPattern[] {
  const r = DebugPatternSchema.array().min(1).safeParse(v);
  return r.success ? r.data : DEFAULT_DEBUG_PATTERNS;
}

function parseTraceGuard(v: unknown): { files: string[]; commits: string[] } {
  const g = isRecord(v) ? v : {};
  const files = TraceGuardSchema.shape.files.safeParse(g.files);
  const commits = TraceGuardSchema.shape.commits.safeParse(g.commits);
  return {
    files: files.success && files.data ? files.data : DEFAULT_TRACE_FILE_GLOBS,
    commits: commits.success && commits.data ? commits.data : DEFAULT_TRACE_COMMIT_PATTERNS,
  };
}

function examples(items: string[]): string {
  const shown = items.slice(0, MAX_EXAMPLES).join("; ");
  return items.length > MAX_EXAMPLES ? `${shown}; … and ${items.length - MAX_EXAMPLES} more` : shown;
}

function oneLine(s: string, max = 120): string {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export class ChecksService {
  constructor(
    private readonly deps: HarnessDeps,
    private readonly runs: RunService,
    private readonly features: FeatureService,
    private readonly repos: RepoService,
    private readonly sessions: SessionService,
  ) {}

  /** No commands run: status, at least one check command, enough meaningful features. */
  async quickReadiness(repo: Repo): Promise<{ ready: boolean; missing: string[] }> {
    const fresh = (await this.deps.prisma.repo.findUnique({ where: { id: repo.id } })) ?? repo;
    const missing: string[] = [];
    if (fresh.status !== "ready") missing.push(`repo status is "${fresh.status}", not "ready"`);
    if (parseCheckCommands(fresh.checkCommands).length === 0) missing.push("no check commands configured");
    const bad = await this.featureProblem(repo.id);
    if (bad) missing.push(bad);
    return { ready: missing.length === 0, missing };
  }

  private async featureProblem(repoId: string): Promise<string | null> {
    const all = await this.deps.prisma.feature.findMany({ where: { repoId }, orderBy: { key: "asc" } });
    if (all.length < MIN_FEATURES) return `${all.length} of ${MIN_FEATURES} required features defined`;
    const trivial: string[] = [];
    for (const f of all) {
      try {
        assertMeaningfulVerification(f.verification);
      } catch (e) {
        if (!(e instanceof HarnessError)) throw e;
        trivial.push(f.key);
      }
    }
    return trivial.length > 0 ? `features with a trivial verification: ${trivial.join(", ")}` : null;
  }

  private async runCheck(
    repo: Repo,
    info: WorktreeInfo,
    session: Session,
    kind: "check" | "setup",
    name: string,
    command: string,
    c: { timeoutSec?: number | null; exclusive: boolean },
    runIds: string[],
  ): Promise<Issue | null> {
    const run = await this.runs.runToCompletion({
      repo,
      sessionId: session.id,
      worktreePath: info.worktreePath,
      kind,
      command,
      timeoutSec: RunService.timeoutFor(c),
      exclusive: c.exclusive,
    });
    runIds.push(run.id);
    if (run.status === "passed" && !run.headMoved) return null;
    const tail = lastLines(run.stdoutTail + (run.stderrTail ? "\n" + run.stderrTail : ""), 20).trim();
    const what = kind === "setup" ? "Setup command" : `Check "${name}"`;
    if (run.status === "passed") {
      return {
        check: kind === "setup" ? "setup" : "checks",
        error: `${what} passed, but something changed the branch or commit while it ran: ${command}`,
        why: `The result of run ${run.id} does not count, because it may be for other code than the current commit.`,
        fix: `Make sure neither the command nor anyone else commits or switches branches during the run, then ${
          kind === "setup" ? "run harness_check_readiness again" : "try again"
        }.`,
      };
    }
    return {
      check: kind === "setup" ? "setup" : "checks",
      error: `${what} ${run.status === "timed_out" ? "timed out" : "failed"}: ${command}`,
      why: `Run ${run.id} ended ${run.status}${run.exitCode === null ? "" : ` (exit ${run.exitCode})`}.${tail ? `\nLast output:\n${tail}` : ""}`,
      fix:
        kind === "setup"
          ? "Fix the setup command or the environment, then run harness_check_readiness again."
          : "Fix the failure (run the command in your worktree), commit, and hand off again.",
    };
  }

  private traceFileIssue(files: string[]): Issue {
    return {
      check: "trace_files",
      error: `${files.length} AI-trace file(s) are tracked in git: ${examples(files)}`,
      why: "Managed repos must contain no traces of AI tooling; guidance lives in the central harness, never in the repo.",
      fix:
        "Delete them from the repo (`git rm <file>`) and commit. If a tool needs the file locally, untrack it instead " +
        "(`git rm --cached <file>`), list it in `.git/info/exclude` so it stays out of `git status`, and commit. " +
        "Do not use `.gitignore`: it is tracked and would itself name the AI tool.",
    };
  }

  private cleanTreeIssue(why: string, fix: string): Issue {
    return {
      check: "clean_tree",
      error: "The working tree has uncommitted or untracked changes.",
      why,
      fix: `${fix} Local-only files that must stay untracked go in \`.git/info/exclude\` (not the tracked \`.gitignore\`).`,
    };
  }

  /**
   * Lines added since `startCommit` that are also added relative to main's merge-base: a multiset
   * intersection on (file, text), so lines that only arrived with main's commits drop out.
   */
  private async sessionAddedLines(
    cwd: string,
    startCommit: string,
    head: string,
    mainCommit: string | null,
  ): Promise<Array<{ file: string; text: string }>> {
    const sinceStart = await addedLines(cwd, startCommit, head);
    if (mainCommit === null || sinceStart.length === 0) return sinceStart;
    let base: string;
    try {
      base = await mergeBase(cwd, head, mainCommit);
    } catch (e) {
      if (e instanceof GitCommandError) return sinceStart; // unrelated histories: scan everything
      throw e;
    }
    const counts = new Map<string, number>();
    const keyOf = (l: { file: string; text: string }) => `${l.file}\x00${l.text}`;
    for (const l of await addedLines(cwd, base, head)) counts.set(keyOf(l), (counts.get(keyOf(l)) ?? 0) + 1);
    return sinceStart.filter((l) => {
      const n = counts.get(keyOf(l)) ?? 0;
      if (n === 0) return false;
      counts.set(keyOf(l), n - 1);
      return true;
    });
  }

  /**
   * Base for the squash recipe: merge-base(HEAD, main) when it descends from startCommit (main was merged or
   * rebased in during the session, so resetting to startCommit would swallow main's commits); else startCommit.
   */
  private async squashBase(cwd: string, startCommit: string, head: string, mainCommit: string | null): Promise<string> {
    if (mainCommit === null) return startCommit;
    try {
      const base = await mergeBase(cwd, head, mainCommit);
      if (base !== startCommit && (await isAncestor(cwd, startCommit, base))) return base;
    } catch {
      // unrelated histories or a vanished start commit: fall back to startCommit
    }
    return startCommit;
  }

  async readiness(
    repo: Repo,
    info: WorktreeInfo,
    session: Session,
  ): Promise<{ ready: boolean; issues: Issue[]; runIds: string[] }> {
    const issues: Issue[] = [];
    const runIds: string[] = [];
    const fresh = (await this.deps.prisma.repo.findUnique({ where: { id: repo.id } })) ?? repo;

    // 1. setup
    let setupOk = true;
    if (fresh.setupCommand) {
      const issue = await this.runCheck(fresh, info, session, "setup", "setup", fresh.setupCommand, { exclusive: true }, runIds);
      if (issue) {
        issues.push(issue);
        setupOk = false;
      }
    }

    // 2. check commands (skipped when setup failed)
    const checks = parseCheckCommands(fresh.checkCommands);
    if (checks.length === 0) {
      issues.push({
        check: "checks",
        error: "No check commands are configured.",
        why: "Readiness needs at least one command (tests, lint, build) that proves the baseline is healthy.",
        fix: "Configure checkCommands with harness_update_config, then run harness_check_readiness again.",
      });
    } else if (setupOk) {
      for (const c of checks) {
        const issue = await this.runCheck(fresh, info, session, "check", c.name, c.command, c, runIds);
        if (issue) issues.push(issue);
      }
    }

    // 3. features
    const featureProblem = await this.featureProblem(repo.id);
    if (featureProblem) {
      issues.push({
        check: "features",
        error: `Not enough valid features: ${featureProblem}.`,
        why: `Readiness needs at least ${MIN_FEATURES} features, each with a meaningful verification command.`,
        fix: "Add or fix features with harness_upsert_feature (a real verification command, not a trivial one).",
      });
    }

    // 4. clean tree
    if (await isDirty(info.worktreePath)) {
      issues.push(
        this.cleanTreeIssue(
          "Readiness is judged against a committed baseline.",
          "Commit or discard the changes, then run harness_check_readiness again.",
        ),
      );
    }

    // 5. trace files
    const guard = parseTraceGuard(fresh.traceGuard);
    const traced = findTraceFiles(await trackedFiles(info.worktreePath), guard.files);
    if (traced.length > 0) issues.push(this.traceFileIssue(traced));

    const ready = issues.length === 0;
    if (ready && fresh.status !== "ready") {
      await this.deps.prisma.repo.update({ where: { id: repo.id }, data: { status: "ready" } });
    }
    return { ready, issues, runIds };
  }

  async handoff(
    repo: Repo,
    info: WorktreeInfo,
    session: Session,
    input: HandoffInput,
  ): Promise<{ clean: boolean; closed: boolean; issues: Issue[]; session: Session }> {
    const { prisma } = this.deps;
    const issues: Issue[] = [];
    const runIds: string[] = [];
    const cwd = info.worktreePath;
    const fresh = (await prisma.repo.findUnique({ where: { id: repo.id } })) ?? repo;

    await this.features.refreshGitState(fresh, info, session.id);
    const heldTasks = async () =>
      (await this.features.list(repo.id)).filter(
        (f) => f.claimWorktree === info.worktreePath && (f.state === "active" || f.state === "blocked" || f.state === "passing"),
      );
    let held = await heldTasks();
    const head = await headOf(cwd);

    // 1. check commands
    if (held.length > 0 || head !== session.startCommit) {
      for (const c of parseCheckCommands(fresh.checkCommands)) {
        const issue = await this.runCheck(fresh, info, session, "check", c.name, c.command, c, runIds);
        if (issue) issues.push(issue);
      }
      // The checks may have queued behind a verify of this worktree that has since promoted the task.
      held = await heldTasks();
    }

    // 2. clean tree
    if (await isDirty(cwd)) {
      issues.push(
        this.cleanTreeIssue(
          "A handoff must leave every change committed so the next session starts from a known state.",
          "Commit (or discard) your changes, then call harness_handoff again.",
        ),
      );
    }

    // 3 + 4. claims and stale passes
    for (const f of held) {
      if (f.state === "passing") {
        if (f.stale) {
          issues.push({
            check: "stale",
            error: `${f.key} passed earlier but the branch has moved since.`,
            why: "The recorded pass no longer reflects the current HEAD.",
            fix: `Run harness_verify_feature for ${f.key} again on the current HEAD, then hand off.`,
          });
        }
      } else if (f.state === "active") {
        if (input.pauseNote) {
          // Guarded: a concurrent promotion or release must not get this worktree's note.
          await prisma.feature.updateMany({
            where: { id: f.id, state: "active", claimWorktree: info.worktreePath },
            data: { pauseNote: input.pauseNote },
          });
        } else {
          issues.push({
            check: "claim",
            error: `${f.key} is still active and unverified in this worktree.`,
            why: "Leaving an active claim without a note strands the task for the next agent.",
            fix: `Verify ${f.key}, or release it with a reason, or pass pauseNote to hand it off mid-way.`,
          });
        }
      }
    }

    // Spec §12.4: scan only this session's work. When main was merged into the branch (or the branch was
    // rebased onto it), startCommit..HEAD also holds main's commits; those are not this worker's.
    const main = await this.repos.mainBranch(fresh, info);
    const mainCommit = info.branch === main ? null : await resolveMain(cwd, main);

    // 5. debug lines in the added diff
    const patterns = parseDebugPatterns(fresh.debugPatterns);
    try {
      const hits = findDebugLines(await this.sessionAddedLines(cwd, session.startCommit, head, mainCommit), patterns);
      if (hits.length > 0) {
        issues.push({
          check: "debug",
          error: `${hits.length} debug/leftover line(s) were added: ${examples(hits.map((h) => `${h.file}: ${oneLine(h.text)}`))}`,
          why: "Debug statements and TODO markers must not reach the merge.",
          fix: "Remove them, commit, and hand off again.",
        });
      }
    } catch (e) {
      issues.push({
        check: "debug",
        error: `Could not scan the diff since ${session.startCommit.slice(0, 7)}.`,
        why: `git failed (${oneLine(String((e as Error).message))}); the start commit may be gone after a history rewrite.`,
        fix: "Fix the history, or hand off with force: true and a reason.",
      });
    }

    // 6. trace files + trace commits
    const guard = parseTraceGuard(fresh.traceGuard);
    const traced = findTraceFiles(await trackedFiles(cwd), guard.files);
    if (traced.length > 0) issues.push(this.traceFileIssue(traced));
    try {
      const commits = await commitMessages(cwd, session.startCommit, head, {
        exclude: mainCommit ? [mainCommit] : [],
        // ^main already drops main's own merges, so with main resolved the worker's merge commits are scanned too.
        noMerges: mainCommit === null,
      });
      const hits = findTraceCommits(commits, guard.commits);
      if (hits.length > 0) {
        issues.push({
          check: "trace_commits",
          error: `${hits.length} commit message line(s) carry AI attribution: ${examples(hits.map((h) => `${h.sha.slice(0, 7)} ${oneLine(h.line)}`))}`,
          why: "Managed repos must contain no traces of AI, including commit attribution.",
          fix:
            `Rewrite this session's commits without the attribution: run \`git reset --soft ${await this.squashBase(cwd, session.startCommit, head, mainCommit)}\`, ` +
            `then make one clean commit (\`git commit -m "<message>"\`) with no AI trailer, and hand off again.`,
        });
      }
    } catch (e) {
      issues.push({
        check: "trace_commits",
        error: `Could not read commit messages since ${session.startCommit.slice(0, 7)}.`,
        why: `git failed (${oneLine(String((e as Error).message))}); the start commit may be gone after a history rewrite.`,
        fix: "Fix the history, or hand off with force: true and a reason.",
      });
    }

    // 7. close
    const clean = issues.length === 0;
    const close = clean || input.force;
    let result = session;
    if (close) {
      result = await this.sessions.close(session.id, {
        status: clean ? "clean" : "unclean",
        endCommit: head,
        summary: input.summary,
        notes: {
          completed: input.completed,
          nextSteps: input.nextSteps,
          knownIssues: input.knownIssues,
          testStatus: input.testStatus ?? null,
        },
        handoffReport: { issues, runIds },
        ...(clean ? {} : { forceReason: input.reason }),
      });
    }
    await recordEvent(prisma, session.id, {
      kind: "state_change",
      name: clean ? "handoff: clean" : close ? "handoff: unclean" : "handoff: rejected",
      output: { issues: issues.map((i) => i.check), runIds },
      ok: clean,
    });
    return { clean, closed: close, issues, session: result };
  }
}
