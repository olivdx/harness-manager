import { execFile } from "node:child_process";
import { promises as fs, realpath } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const realpathNative = promisify(realpath.native);

export interface GitFixture {
  dir: string;
  commit(files: Record<string, string>, message: string): Promise<string>;
  branch(name: string): Promise<void>;
  worktree(branch: string, dirName?: string): Promise<string>;
  git(args: string[], cwd?: string): Promise<string>;
  dispose(): Promise<void>;
}

/** Drops inherited GIT_* variables that redirect the repo (e.g. when run from a git hook). */
function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
    "GIT_NAMESPACE",
    "GIT_CEILING_DIRECTORIES",
  ]) {
    delete env[k];
  }
  return env;
}

export async function createGitRepo(
  opts: { dirName?: string; defaultBranch?: string } = {},
): Promise<GitFixture> {
  // realpath: on Windows tmpdir() may be an 8.3 short path while git reports long paths.
  const root = await realpathNative(await fs.mkdtemp(path.join(os.tmpdir(), "hm-git-")));
  const dir = path.join(root, opts.dirName ?? "repo");
  await fs.mkdir(dir, { recursive: true });

  const git = async (args: string[], cwd: string = dir): Promise<string> => {
    const { stdout } = await execFileAsync("git", args, { cwd, encoding: "utf8", env: cleanGitEnv() });
    return stdout.trim();
  };

  const commit = async (files: Record<string, string>, message: string): Promise<string> => {
    for (const [rel, content] of Object.entries(files)) {
      const target = path.join(dir, rel);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
    }
    await git(["add", "-A"]);
    await git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  try {
    await git(["init", "-b", opts.defaultBranch ?? "main"]);
    await git(["config", "user.name", "Harness Test"]);
    await git(["config", "user.email", "harness-test@example.invalid"]);
    await git(["config", "commit.gpgsign", "false"]);
    // Unique message per fixture: same-second commits otherwise share a SHA (1s timestamp resolution).
    await commit({ "README.md": "# fixture\n" }, `initial commit ${randomUUID()}`);
  } catch (e) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    throw e;
  }

  return {
    dir,
    commit,
    git,
    async branch(name) {
      await git(["branch", name]);
    },
    async worktree(branch, dirName) {
      // resolve: an absolute dirName (e.g. a worktree nested inside the repo) is used as is.
      const wt = path.resolve(root, dirName ?? branch.replace(/[^A-Za-z0-9._-]/g, "-"));
      await git(["worktree", "add", "-b", branch, wt]);
      return wt;
    },
    async dispose() {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
