import type { WorktreeInfo, WorktreeProgress } from "../git/inspect.js";
import type { ExecResult } from "../runner/exec.js";

export interface ExecRequest {
  command: string;
  cwd: string;
  shell: string | null;
  timeoutSec: number;
}

/**
 * Everything the harness does where the code is: a fixed list, so there is no "run any git command".
 * Paths belong to the machine; anywhere else they are opaque strings.
 */
export interface MachineOps {
  /** Accepts an absolute path or a file:// URI of this machine. */
  inspectWorktree(repoRoot: string): Promise<WorktreeInfo>;
  worktreeExists(worktreePath: string): Promise<boolean>;
  headOf(cwd: string): Promise<string>;
  /** null when HEAD is detached. */
  currentBranch(cwd: string): Promise<string | null>;
  isDirty(cwd: string): Promise<boolean>;
  detectMainBranch(cwd: string, override: string | null): Promise<string>;
  resolveMain(cwd: string, main: string): Promise<string | null>;
  /** false also when the commit is missing. */
  isAncestor(cwd: string, commit: string, ref: string): Promise<boolean>;
  /** null when the histories are unrelated or a commit is missing. */
  mergeBase(cwd: string, a: string, b: string): Promise<string | null>;
  diffStat(cwd: string, base: string, head: string): Promise<{ files: number; insertions: number; deletions: number }>;
  addedLines(cwd: string, from: string, to: string): Promise<Array<{ file: string; text: string }>>;
  commitMessages(
    cwd: string,
    from: string,
    to: string,
    opts?: { exclude?: string[]; noMerges?: boolean },
  ): Promise<Array<{ sha: string; message: string }>>;
  trackedFiles(cwd: string): Promise<string[]>;
  /** What the worktree at `cwd` adds to `main`. A plug from before this operation refuses it. */
  worktreeProgress(cwd: string, main: string): Promise<WorktreeProgress>;
  /** Rejects when the command cannot start; a non-zero exit, a timeout and an abort resolve. */
  exec(req: ExecRequest, signal?: AbortSignal): Promise<ExecResult>;
  /** Mirrored skills: "<source>:<skill>" -> tree SHA. */
  skillTrees(): Promise<Record<string, string>>;
  /** Replaces the skill's folder with exactly `files`. */
  writeSkill(
    source: string,
    skill: string,
    files: Array<{ path: string; contentBase64: string }>,
    treeSha: string,
  ): Promise<void>;
  removeSkill(source: string, skill: string): Promise<void>;
  /** Absolute path, with this machine's separators, of the skill's folder or of a file in it. */
  skillPath(source: string, skill: string, file?: string): Promise<string>;
}

export interface Machine {
  readonly id: string;
  readonly name: string;
  readonly maxParallelRuns: number;
  /** Aborted when the connection to the machine is gone; never aborted for the local machine. */
  readonly closed: AbortSignal;
  readonly ops: MachineOps;
}

/** A worktree and the machine it is on. */
export interface Checkout extends WorktreeInfo {
  machine: Machine;
}
