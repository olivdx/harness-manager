import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface GitFixture {
  dir: string;
  commit(files: Record<string, string>, message: string): Promise<string>;
  branch(name: string): Promise<void>;
  worktree(branch: string, dirName?: string): Promise<string>;
  git(args: string[], cwd?: string): Promise<string>;
  dispose(): Promise<void>;
}

export async function createGitRepo(
  opts: { dirName?: string; defaultBranch?: string } = {},
): Promise<GitFixture> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "hm-git-"));
  const dir = path.join(root, opts.dirName ?? "repo");
  await fs.mkdir(dir, { recursive: true });

  const git = async (args: string[], cwd: string = dir): Promise<string> => {
    const { stdout } = await execFileAsync("git", args, { cwd, encoding: "utf8" });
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
    await commit({ "README.md": "# fixture\n" }, "initial commit");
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
      const wt = path.join(root, dirName ?? branch.replace(/[^A-Za-z0-9._-]/g, "-"));
      await git(["worktree", "add", "-b", branch, wt]);
      return wt;
    },
    async dispose() {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
