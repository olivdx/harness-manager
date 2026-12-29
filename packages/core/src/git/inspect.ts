import { stat } from "node:fs/promises";
import path from "node:path";
import { HarnessError } from "../errors.js";
import { git, gitRaw, GitCommandError } from "./git.js";

export interface WorktreeInfo {
  worktreePath: string;
  mainCheckoutPath: string;
  rootCommit: string;
  branch: string | null;
  headSha: string;
  remoteUrl: string | null;
}

/** What a worktree adds to main. */
export interface WorktreeProgress {
  /** Commits on HEAD that main does not have. */
  commits: number;
  /** Files that differ from where HEAD left main: committed, uncommitted and untracked, without ignored ones. */
  files: number;
  /** Age of the newest of the last commit and the uncommitted files; null when there is nothing to date. */
  changedMsAgo: number | null;
}

export function normalizePath(p: string): string {
  let out = path.resolve(p).replace(/\\/g, "/");
  if (out.length > 1 && out.endsWith("/") && !/^[A-Za-z]:\/$/.test(out)) {
    out = out.replace(/\/+$/, "");
  }
  if (process.platform === "win32") {
    out = out.replace(/^([A-Za-z]):/, (_m, d: string) => `${d.toLowerCase()}:`);
  }
  return out;
}

async function ok(cwd: string, args: string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch (e) {
    if (e instanceof GitCommandError) return false;
    throw e;
  }
}

export async function headOf(cwd: string): Promise<string> {
  return git(cwd, ["rev-parse", "HEAD"]);
}

export async function currentBranch(cwd: string): Promise<string | null> {
  try {
    return await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  } catch (e) {
    if (e instanceof GitCommandError && e.exitCode === 1) return null;
    throw e;
  }
}

async function oldestRoot(cwd: string): Promise<string> {
  const out = await git(cwd, ["log", "--max-parents=0", "--format=%H %ct", "HEAD"]);
  const roots = out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha = "", ct = "0"] = l.split(" ");
      return { sha, ct: Number(ct) };
    })
    .sort((a, b) => a.ct - b.ct || (a.sha < b.sha ? -1 : 1));
  return roots[0]!.sha;
}

export async function inspectWorktree(repoRoot: string): Promise<WorktreeInfo> {
  let top: string;
  try {
    top = await git(repoRoot, ["rev-parse", "--show-toplevel"]);
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException | undefined)?.cause as NodeJS.ErrnoException | undefined;
    if (e instanceof GitCommandError || missing?.code === "ENOENT") {
      throw new HarnessError({
        code: "NOT_A_GIT_REPO",
        error: `"${repoRoot}" is not inside a git repository.`,
        why: "The harness identifies repos and worktrees through git, and git found no repository there.",
        fix: `Run the command from inside a git repository, or run \`git init\` and make a first commit in "${repoRoot}".`,
      });
    }
    throw e;
  }

  let headSha: string;
  try {
    headSha = await headOf(top);
  } catch (e) {
    if (e instanceof GitCommandError) {
      throw new HarnessError({
        code: "NO_COMMITS",
        error: `The repository at "${top}" has no commits yet.`,
        why: "The harness records commits and the oldest root commit, which do not exist until the first commit is made.",
        fix: "Make a first commit (`git add -A && git commit -m \"initial commit\"`), then retry.",
      });
    }
    throw e;
  }

  const commonDir = await git(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const rootCommit = await oldestRoot(top);
  const branch = await currentBranch(top);
  let remoteUrl: string | null = null;
  try {
    remoteUrl = (await git(top, ["remote", "get-url", "origin"])) || null;
  } catch (e) {
    if (!(e instanceof GitCommandError)) throw e;
  }

  return {
    worktreePath: normalizePath(top),
    mainCheckoutPath: normalizePath(path.dirname(commonDir)),
    rootCommit,
    branch,
    headSha,
    remoteUrl,
  };
}

export async function detectMainBranch(cwd: string, override: string | null): Promise<string> {
  if (override) return override;
  try {
    const ref = await git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const name = ref.replace(/^origin\//, "");
    if (name) return name;
  } catch (e) {
    if (!(e instanceof GitCommandError)) throw e;
  }
  for (const b of ["main", "master"]) {
    if (await ok(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${b}`])) return b;
  }
  return "main";
}

export function isAncestor(cwd: string, commit: string, ref: string): Promise<boolean> {
  return ok(cwd, ["merge-base", "--is-ancestor", commit, ref]);
}

/** Normalized paths of every worktree of the repository that `cwd` belongs to. */
async function worktreePaths(cwd: string): Promise<Set<string>> {
  const out = await git(cwd, ["worktree", "list", "--porcelain"]);
  const paths = new Set<string>();
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) paths.add(normalizePath(line.slice("worktree ".length).replace(/\r$/, "")));
  }
  return paths;
}

/**
 * True when `git status` reports anything, including untracked files (intended), except linked
 * worktrees of this repo nested inside the checkout (Claude Code puts them under `.claude/worktrees/`).
 * `-uall` lists such a worktree as its own `?? dir/` entry because it holds a `.git` file, so a
 * directory with other untracked files still shows those files. Uses no optional locks so the
 * managed repo's index is never touched.
 */
export async function isDirty(cwd: string): Promise<boolean> {
  const out = await gitRaw(cwd, ["--no-optional-locks", "status", "--porcelain", "-z", "-uall"]);
  const entries = out.split("\x00").filter(Boolean);
  if (entries.length === 0) return false;
  const nestedDirs: string[] = [];
  for (const e of entries) {
    if (!e.startsWith("?? ") || !e.endsWith("/")) return true;
    nestedDirs.push(e.slice(3));
  }
  // Porcelain paths are relative to the top of the worktree.
  const [top, linked] = await Promise.all([git(cwd, ["rev-parse", "--show-toplevel"]), worktreePaths(cwd)]);
  return nestedDirs.some((d) => !linked.has(normalizePath(path.join(top, d))));
}

/** The commit a ref names, or null when the ref does not exist. */
export async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  try {
    return await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch (e) {
    if (e instanceof GitCommandError) return null;
    throw e;
  }
}

/** The main branch as a commit: the local branch, else origin's copy; null when neither exists. */
export async function resolveMain(cwd: string, main: string): Promise<string | null> {
  return (await resolveCommit(cwd, `refs/heads/${main}`)) ?? (await resolveCommit(cwd, `refs/remotes/origin/${main}`));
}

export async function addedLines(
  cwd: string,
  from: string,
  to: string,
): Promise<Array<{ file: string; text: string }>> {
  const out = await gitRaw(cwd, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=0",
    "--no-color",
    `${from}..${to}`,
  ]);
  const result: Array<{ file: string; text: string }> = [];
  let file: string | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of out.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("+")) {
        newLeft--;
        if (file !== null) result.push({ file, text: line.slice(1) });
        continue;
      }
      if (line.startsWith("-")) {
        oldLeft--;
        continue;
      }
      if (line.startsWith("\\")) continue;
    }
    oldLeft = 0;
    newLeft = 0;
    if (line.startsWith("diff --git ")) {
      file = null;
    } else if (line.startsWith("+++ ")) {
      const target = line.slice(4).replace(/\t$/, "");
      file = target === "/dev/null" ? null : target.replace(/^b\//, "");
    } else if (line.startsWith("@@ ")) {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (m) {
        oldLeft = m[1] === undefined ? 1 : Number(m[1]);
        newLeft = m[2] === undefined ? 1 : Number(m[2]);
      }
    }
  }
  return result;
}

/**
 * Messages of the commits in `from..to`. `exclude` drops commits reachable from those revisions
 * (e.g. main, so main's commits merged into a branch are not attributed to it); `noMerges` skips merge commits.
 */
export async function commitMessages(
  cwd: string,
  from: string,
  to: string,
  opts: { exclude?: string[]; noMerges?: boolean } = {},
): Promise<Array<{ sha: string; message: string }>> {
  const out = await gitRaw(cwd, [
    "log",
    "--format=%H%x00%B%x1e",
    ...(opts.noMerges ? ["--no-merges"] : []),
    `${from}..${to}`,
    ...(opts.exclude ?? []).map((r) => `^${r}`),
    "--",
  ]);
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r.length > 0)
    .map((r) => {
      const i = r.indexOf("\x00");
      return { sha: r.slice(0, i), message: r.slice(i + 1).trim() };
    });
}

export async function trackedFiles(cwd: string): Promise<string[]> {
  return (await gitRaw(cwd, ["ls-files", "-z"])).split("\x00").filter(Boolean);
}

export function mergeBase(cwd: string, a: string, b: string): Promise<string> {
  return git(cwd, ["merge-base", a, b]);
}

export async function diffStat(
  cwd: string,
  base: string,
  head: string,
): Promise<{ files: number; insertions: number; deletions: number }> {
  const out = await gitRaw(cwd, ["diff", "--numstat", "-z", "--no-renames", base, head]);
  let files = 0;
  let insertions = 0;
  let deletions = 0;
  for (const rec of out.split("\x00")) {
    const m = /^(\d+|-)\t(\d+|-)\t/.exec(rec.replace(/^\n/, ""));
    if (!m) continue;
    files++;
    if (m[1] !== "-") insertions += Number(m[1]);
    if (m[2] !== "-") deletions += Number(m[2]);
  }
  return { files, insertions, deletions };
}

/** `cwd` is the top of the worktree. Fails when `main` does not exist or shares no history with HEAD. */
export async function worktreeProgress(cwd: string, main: string): Promise<WorktreeProgress> {
  const mainSha = await resolveMain(cwd, main);
  if (!mainSha) throw new Error(`Branch ${main} does not exist in ${cwd}`);
  const names = async (args: string[]) => (await gitRaw(cwd, args)).split("\x00").filter(Boolean);
  const changedSince = (rev: string) =>
    names(["diff", "--name-only", "-z", "--no-renames", "--no-relative", "--no-ext-diff", rev, "--"]);
  const [commits, sinceMain, uncommitted, others] = await Promise.all([
    git(cwd, ["rev-list", "--count", `${mainSha}..HEAD`]).then(Number),
    mergeBase(cwd, mainSha, "HEAD").then(changedSince),
    changedSince("HEAD"),
    names(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  // A path ending in "/" is another repo or worktree nested in this one.
  const untracked = others.filter((f) => !f.endsWith("/"));
  const times = await Promise.all(
    [...uncommitted, ...untracked].map((f) =>
      stat(path.join(cwd, f)).then(
        (s) => s.mtimeMs,
        () => 0, // deleted
      ),
    ),
  );
  if (commits > 0) times.push(Number(await git(cwd, ["log", "-1", "--format=%ct", "HEAD"])) * 1000);
  const last = times.reduce((a, b) => Math.max(a, b), 0);
  return {
    commits,
    files: new Set([...sinceMain, ...untracked]).size,
    changedMsAgo: last > 0 ? Math.max(0, Math.round(Date.now() - last)) : null,
  };
}
