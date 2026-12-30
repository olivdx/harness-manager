import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import { createGitRepo, type GitFixture } from "../testing/index.js";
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
  trackedFiles,
  worktreeProgress,
} from "./inspect.js";

const isWin = process.platform === "win32";
const fixtures: GitFixture[] = [];
const tmpDirs: string[] = [];

async function repo(opts?: { dirName?: string; defaultBranch?: string }): Promise<GitFixture> {
  const f = await createGitRepo(opts);
  fixtures.push(f);
  return f;
}

afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.dispose();
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("normalizePath", () => {
  it("strips trailing slash and uses forward slashes", () => {
    expect(normalizePath("/a/b/")).toBe(normalizePath("/a/b"));
    expect(normalizePath("/a/b")).not.toContain("\\");
    expect(normalizePath("/a/b").endsWith("/")).toBe(false);
  });
  it.skipIf(!isWin)("lower-cases drive letter and unifies separators", () => {
    expect(normalizePath("D:\\x\\")).toBe("d:/x");
    expect(normalizePath("d:/x")).toBe("d:/x");
    expect(normalizePath("D:/x")).toBe("d:/x");
    expect(normalizePath("C:\\")).toBe("c:/");
  });
});

describe("inspectWorktree", () => {
  it("gives same root/main checkout for main and linked worktree", async () => {
    const f = await repo({ dirName: "Dự án có dấu cách" });
    const wt = await f.worktree("feat/x");
    const a = await inspectWorktree(f.dir);
    const b = await inspectWorktree(wt);
    expect(a.rootCommit).toBe(b.rootCommit);
    expect(a.rootCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(a.mainCheckoutPath).toBe(b.mainCheckoutPath);
    expect(a.mainCheckoutPath).toBe(a.worktreePath);
    expect(a.worktreePath).not.toBe(b.worktreePath);
    expect(a.branch).toBe("main");
    expect(b.branch).toBe("feat/x");
    expect(a.remoteUrl).toBeNull();
    expect(b.headSha).toBe(await headOf(wt));
  });

  it("returns the oldest root when several roots exist", async () => {
    const f = await repo();
    const first = await f.git(["rev-list", "--max-parents=0", "HEAD"]);
    await f.git(["checkout", "--orphan", "other"]);
    await new Promise((r) => setTimeout(r, 1100));
    await f.commit({ "o.txt": "o" }, "orphan root");
    await f.git(["merge", "--allow-unrelated-histories", "-m", "merge", "main"]);
    const info = await inspectWorktree(f.dir);
    expect(info.rootCommit).toBe(first);
  });

  it("yields identical worktreePath for path variants", async () => {
    const f = await repo();
    const base = (await inspectWorktree(f.dir)).worktreePath;
    expect((await inspectWorktree(f.dir + "/")).worktreePath).toBe(base);
    if (isWin) {
      expect((await inspectWorktree(f.dir + "\\")).worktreePath).toBe(base);
      const upper = f.dir[0]!.toUpperCase() + f.dir.slice(1);
      const lower = f.dir[0]!.toLowerCase() + f.dir.slice(1);
      expect((await inspectWorktree(upper)).worktreePath).toBe(base);
      expect((await inspectWorktree(lower.replace(/\\/g, "/"))).worktreePath).toBe(base);
    }
  });

  it("throws NOT_A_GIT_REPO for a non-repo directory", async () => {
    const d = mkdtempSync(path.join(os.tmpdir(), "hm-nogit-"));
    tmpDirs.push(d);
    const err = await inspectWorktree(d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as HarnessError).code).toBe("NOT_A_GIT_REPO");
  });

  it("throws NOT_A_GIT_REPO for a missing directory", async () => {
    const err = await inspectWorktree(path.join(os.tmpdir(), "hm-does-not-exist-xyz")).catch((e: unknown) => e);
    expect((err as HarnessError).code).toBe("NOT_A_GIT_REPO");
  });

  it("throws NO_COMMITS for git init without commits", async () => {
    const d = mkdtempSync(path.join(os.tmpdir(), "hm-nocommit-"));
    tmpDirs.push(d);
    execFileSync("git", ["init", "-b", "main"], { cwd: d });
    const err = await inspectWorktree(d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as HarnessError).code).toBe("NO_COMMITS");
    expect((err as HarnessError).fix).toMatch(/commit/i);
  });

  it("reports branch null on detached HEAD", async () => {
    const f = await repo();
    await f.git(["checkout", "--detach"]);
    expect((await inspectWorktree(f.dir)).branch).toBeNull();
    expect(await currentBranch(f.dir)).toBeNull();
  });

  it("reports origin url when present", async () => {
    const f = await repo();
    await f.git(["remote", "add", "origin", "https://example.invalid/r.git"]);
    expect((await inspectWorktree(f.dir)).remoteUrl).toBe("https://example.invalid/r.git");
  });
});

describe("detectMainBranch", () => {
  it("finds master when there is no main and no remote", async () => {
    const f = await repo({ defaultBranch: "master" });
    expect(await detectMainBranch(f.dir, null)).toBe("master");
  });
  it("prefers the override", async () => {
    const f = await repo({ defaultBranch: "master" });
    expect(await detectMainBranch(f.dir, "trunk")).toBe("trunk");
  });
  it("finds main locally", async () => {
    const f = await repo();
    expect(await detectMainBranch(f.dir, null)).toBe("main");
  });
  it("falls back to main when nothing matches", async () => {
    const f = await repo({ defaultBranch: "dev" });
    expect(await detectMainBranch(f.dir, null)).toBe("main");
  });
  it("uses origin/HEAD when set", async () => {
    const f = await repo({ defaultBranch: "master" });
    await f.git(["update-ref", "refs/remotes/origin/develop", "HEAD"]);
    await f.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
    expect(await detectMainBranch(f.dir, null)).toBe("develop");
  });
});

describe("diff helpers", () => {
  it("addedLines / diffStat / commitMessages / mergeBase / isAncestor / trackedFiles / isDirty", async () => {
    const f = await repo();
    const base = await headOf(f.dir);
    await f.branch("topic");
    await f.git(["checkout", "topic"]);
    const head = await f.commit({ "a.js": "console.log(1)\n" }, "add a\n\nbody line");
    expect(await addedLines(f.dir, base, head)).toContainEqual({ file: "a.js", text: "console.log(1)" });
    expect(await diffStat(f.dir, base, head)).toEqual({ files: 1, insertions: 1, deletions: 0 });
    expect(await diffStat(f.dir, base, base)).toEqual({ files: 0, insertions: 0, deletions: 0 });
    const msgs = await commitMessages(f.dir, base, head);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.sha).toBe(head);
    expect(msgs[0]!.message).toContain("add a");
    expect(msgs[0]!.message).toContain("body line");
    expect(await mergeBase(f.dir, "main", "topic")).toBe(base);
    expect(await isAncestor(f.dir, base, head)).toBe(true);
    expect(await isAncestor(f.dir, head, base)).toBe(false);
    expect(await trackedFiles(f.dir)).toEqual(expect.arrayContaining(["README.md", "a.js"]));
    expect(await isDirty(f.dir)).toBe(false);
    await f.commit({ "b.txt": "x" }, "b");
    execFileSync("git", ["rm", "-q", "--cached", "b.txt"], { cwd: f.dir });
    expect(await isDirty(f.dir)).toBe(true);
  });

  it("handles spaces, non-ASCII paths and header-looking added lines", async () => {
    const f = await repo();
    const base = await headOf(f.dir);
    const head = await f.commit(
      { "a b.js": "one\n", "dá.js": "two\n", "h.txt": "++ x\n--- y\nlast\n" },
      "odd",
    );
    const lines = await addedLines(f.dir, base, head);
    expect(lines).toContainEqual({ file: "a b.js", text: "one" });
    expect(lines).toContainEqual({ file: "dá.js", text: "two" });
    expect(lines).toContainEqual({ file: "h.txt", text: "++ x" });
    expect(lines).toContainEqual({ file: "h.txt", text: "last" });
    expect(lines.every((l) => ["a b.js", "dá.js", "h.txt"].includes(l.file))).toBe(true);
  });

  it("diffStat counts binary files and is locale independent", async () => {
    const f = await repo();
    const base = await headOf(f.dir);
    const head = await f.commit({ "x.txt": "1\n2\n", "bin.dat": "a\u0000b" }, "mix");
    const prev = process.env.LC_ALL;
    process.env.LC_ALL = "vi_VN.UTF-8";
    try {
      expect(await diffStat(f.dir, base, head)).toEqual({ files: 2, insertions: 2, deletions: 0 });
    } finally {
      if (prev === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = prev;
    }
  });

  it("isDirty ignores linked worktrees nested inside the checkout, but not other untracked files", async () => {
    const f = await repo();
    const nested = await f.worktree("feat/w1", path.join(f.dir, ".claude", "worktrees", "w1"));
    expect(await f.git(["status", "--porcelain"])).toContain(".claude/");
    expect(await isDirty(f.dir)).toBe(false);
    expect(await isDirty(nested)).toBe(false);
    const { writeFileSync } = await import("node:fs");
    // Not settings.local.json: a global excludes file may ignore it on a developer machine.
    writeFileSync(path.join(f.dir, ".claude", "notes.txt"), "x");
    expect(await isDirty(f.dir)).toBe(true);
  });

  it("isDirty does not take index.lock-visible changes and flags untracked files", async () => {
    const f = await repo();
    expect(await isDirty(f.dir)).toBe(false);
    await f.git(["config", "alias.zz", "status"]);
    execFileSync("git", ["status", "--porcelain"], { cwd: f.dir });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(f.dir, "new.txt"), "x");
    expect(await isDirty(f.dir)).toBe(true);
  });
});

describe("worktreeProgress", () => {
  const MINUTE = 60_000;
  const write = (dir: string, file: string, text = "x\n") => writeFileSync(path.join(dir, file), text);
  /** Makes the file look last changed `ms` ago. */
  const age = (dir: string, file: string, ms: number) => {
    const at = new Date(Date.now() - ms);
    utimesSync(path.join(dir, file), at, at);
  };
  /** A commit in `wt` made `ms` ago. */
  async function commitIn(f: GitFixture, wt: string, file: string, ms = 0): Promise<void> {
    write(wt, file);
    await f.git(["add", "-A"], wt);
    const at = new Date(Date.now() - ms).toISOString();
    execFileSync("git", ["commit", "-q", "-m", file], { cwd: wt, env: { ...process.env, GIT_COMMITTER_DATE: at } });
  }

  it("is empty for a new branch", async () => {
    const f = await repo();
    const wt = await f.worktree("feat/new");
    expect(await worktreeProgress(wt, "main")).toEqual({ commits: 0, files: 0, changedMsAgo: null });
  });

  it("counts committed, edited, new and deleted files once each, not ignored ones", async () => {
    const f = await repo();
    await f.commit({ ".gitignore": "out/\n", "gone.txt": "x\n", "edit.txt": "x\n" }, "base");
    const wt = await f.worktree("feat/files");
    await commitIn(f, wt, "done.txt");
    write(wt, "done.txt", "again\n");
    write(wt, "edit.txt", "changed\n");
    write(wt, "mới có dấu.txt");
    rmSync(path.join(wt, "gone.txt"));
    mkdirSync(path.join(wt, "out"));
    write(wt, "out/build.js");
    expect(await worktreeProgress(wt, "main")).toMatchObject({ commits: 1, files: 4 });
  });

  it("takes the last change from the newest uncommitted file or the last commit", async () => {
    const f = await repo();
    const wt = await f.worktree("feat/time");
    await commitIn(f, wt, "a.txt", 30 * MINUTE);
    const ago = async () => (await worktreeProgress(wt, "main")).changedMsAgo! / MINUTE;
    expect(await ago()).toBeCloseTo(30, 0);
    write(wt, "README.md", "edited\n");
    age(wt, "README.md", 20 * MINUTE);
    write(wt, "new.txt");
    age(wt, "new.txt", 10 * MINUTE);
    expect(await ago()).toBeCloseTo(10, 0);
    age(wt, "new.txt", 60 * MINUTE);
    expect(await ago()).toBeCloseTo(20, 0);
  });

  it("does not report a file dated in the future as a negative age", async () => {
    const f = await repo();
    const wt = await f.worktree("feat/future");
    write(wt, "new.txt");
    age(wt, "new.txt", -10 * MINUTE);
    expect((await worktreeProgress(wt, "main")).changedMsAgo).toBe(0);
  });

  it("leaves out main's own work, when main moves on, is merged in, and after a rebase", async () => {
    const f = await repo();
    const wt = await f.worktree("feat/main-moves");
    await commitIn(f, wt, "mine.txt");
    await f.commit({ "theirs.txt": "x\n" }, "main moves on");
    expect(await worktreeProgress(wt, "main")).toMatchObject({ commits: 1, files: 1 });
    const before = await headOf(wt);
    await f.git(["merge", "-q", "--no-edit", "main"], wt);
    expect(await worktreeProgress(wt, "main")).toMatchObject({ commits: 2, files: 1 });
    await f.git(["reset", "-q", "--hard", before], wt);
    await f.git(["rebase", "-q", "main"], wt);
    expect(await worktreeProgress(wt, "main")).toMatchObject({ commits: 1, files: 1 });
  });

  it("does not count a linked worktree nested in the checkout", async () => {
    const f = await repo();
    const wt = await f.worktree("feat/outer");
    await f.worktree("feat/inner", path.join(wt, "nested"));
    expect(await worktreeProgress(wt, "main")).toEqual({ commits: 0, files: 0, changedMsAgo: null });
  });

  it("fails when main does not exist", async () => {
    const f = await repo();
    await expect(worktreeProgress(f.dir, "nope")).rejects.toThrow("nope");
  });
});
