import { existsSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { GitCommandError } from "../git/git.js";
import {
  addedLines,
  commitMessages,
  currentBranch,
  detectMainBranch,
  diffStat,
  headOf,
  inspectWorktree,
  isAncestor,
  isDirty,
  mergeBase,
  normalizePath,
  resolveMain,
  trackedFiles,
  worktreeProgress,
} from "../git/inspect.js";
import { execCommand } from "../runner/exec.js";
import { SkillMirror, defaultSkillsDir } from "../skills/mirror.js";
import type { Machine, MachineOps } from "./types.js";

/** The id of the machine this process runs on. */
export const LOCAL_MACHINE_ID = "local";
/** Its name until the server names it after the host. */
export const LOCAL_MACHINE_NAME = "This machine";

/** Default half the CPUs, minimum 1. */
export function defaultMaxParallelRuns(): number {
  return Math.max(1, Math.floor(os.availableParallelism() / 2));
}

/** This process's environment without `names`, whatever their case (Windows ignores it). */
function envWithout(names: string[]): NodeJS.ProcessEnv {
  const hidden = new Set(names.map((n) => n.toUpperCase()));
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !hidden.has(k.toUpperCase())));
}

/**
 * MachineOps on the machine this process runs on. `skillsDir` defaults to HARNESS_SKILLS_DIR or
 * ~/.harness/skills; `hideEnv` names environment variables that commands must not see.
 */
export function localOps(opts: { skillsDir?: string; hideEnv?: string[] } = {}): MachineOps {
  const mirror = new SkillMirror(opts.skillsDir ?? defaultSkillsDir());
  const hideEnv = opts.hideEnv ?? [];
  return {
    inspectWorktree: async (repoRoot) =>
      inspectWorktree(repoRoot.startsWith("file://") ? normalizePath(fileURLToPath(repoRoot)) : repoRoot),
    worktreeExists: async (worktreePath) => existsSync(worktreePath),
    headOf,
    currentBranch,
    isDirty,
    detectMainBranch,
    resolveMain,
    isAncestor,
    mergeBase: async (cwd, a, b) => {
      try {
        return await mergeBase(cwd, a, b);
      } catch (e) {
        if (e instanceof GitCommandError) return null;
        throw e;
      }
    },
    diffStat,
    addedLines,
    commitMessages,
    trackedFiles,
    worktreeProgress,
    exec: (req, signal) => execCommand({ ...req, signal, ...(hideEnv.length > 0 ? { env: envWithout(hideEnv) } : {}) }),
    skillTrees: () => mirror.trees(),
    writeSkill: (source, skill, files, treeSha) =>
      mirror.write(
        source,
        skill,
        files.map((f) => ({ path: f.path, content: Buffer.from(f.contentBase64, "base64") })),
        treeSha,
      ),
    removeSkill: (source, skill) => mirror.remove(source, skill),
    skillPath: async (source, skill, file) =>
      file === undefined ? mirror.dirFor(source, skill) : mirror.fileFor(source, skill, file),
  };
}

/** The machine this process runs on. */
export function localMachine(opts: { maxParallelRuns: number; skillsDir?: string }): Machine {
  return {
    id: LOCAL_MACHINE_ID,
    name: LOCAL_MACHINE_NAME,
    maxParallelRuns: opts.maxParallelRuns,
    closed: new AbortController().signal,
    ops: localOps({ skillsDir: opts.skillsDir }),
  };
}
