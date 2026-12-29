import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitRepo, type GitFixture } from "../testing/git-fixture.js";
import type { MachineOps } from "./types.js";

const UNKNOWN_SHA = "f".repeat(40);
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

async function until(cond: () => boolean, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * What every implementation of MachineOps must do, whether it works in this process or through a connection.
 * The machine under test must share this process's disk, and `make` must give it a skills directory of its own.
 */
export function describeMachineOps(name: string, make: () => Promise<{ ops: MachineOps; close(): Promise<void> }>): void {
  describe(`MachineOps: ${name}`, () => {
    let ops: MachineOps;
    let close: (() => Promise<void>) | undefined;
    let g: GitFixture;
    /** The fixture's first commit, and one that adds, changes and removes lines on top of it. */
    let first: string;
    let second: string;

    beforeAll(async () => {
      ({ ops, close } = await make());
      g = await createGitRepo();
      first = await g.commit({ "a.txt": "one\ntwo\n" }, "first");
      second = await g.commit({ "a.txt": "one\n2\n3\n", "dự án.txt": "xin chào\n" }, "second\n\nwith a body");
    });

    afterAll(async () => {
      await close?.();
      await g?.dispose();
    });

    it("inspectWorktree describes the checkout, from a path or a file:// URI", async () => {
      const byPath = await ops.inspectWorktree(g.dir);
      expect(byPath).toEqual({
        worktreePath: expect.any(String),
        mainCheckoutPath: byPath.worktreePath,
        rootCommit: await g.git(["rev-list", "--max-parents=0", "HEAD"]),
        branch: "main",
        headSha: second,
        remoteUrl: null,
      });
      expect(path.relative(byPath.worktreePath, g.dir)).toBe("");
      expect(await ops.inspectWorktree(pathToFileURL(g.dir).href)).toEqual(byPath);
    });

    it("inspectWorktree refuses a folder outside git, naming it the same way in both forms", async () => {
      const outside = path.dirname(g.dir);
      await expect(ops.inspectWorktree(outside)).rejects.toMatchObject({ code: "NOT_A_GIT_REPO" });
      const err = await ops.inspectWorktree(pathToFileURL(outside).href).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "NOT_A_GIT_REPO" });
      expect((err as Error).message).not.toContain("file://");
    });

    it("worktreeExists tells whether the folder is still there", async () => {
      expect(await ops.worktreeExists(g.dir)).toBe(true);
      expect(await ops.worktreeExists(path.join(g.dir, "missing"))).toBe(false);
    });

    it("headOf and currentBranch follow the checkout; a detached HEAD has no branch", async () => {
      const wt = await g.worktree("feat/head");
      expect(await ops.headOf(wt)).toBe(second);
      expect(await ops.currentBranch(wt)).toBe("feat/head");
      await g.git(["checkout", "-q", "--detach", first], wt);
      expect(await ops.headOf(wt)).toBe(first);
      expect(await ops.currentBranch(wt)).toBeNull();
    });

    it("isDirty sees untracked files", async () => {
      const wt = await g.worktree("feat/dirty");
      expect(await ops.isDirty(wt)).toBe(false);
      writeFileSync(path.join(wt, "new.txt"), "x");
      expect(await ops.isDirty(wt)).toBe(true);
    });

    it("detectMainBranch prefers the override", async () => {
      expect(await ops.detectMainBranch(g.dir, null)).toBe("main");
      expect(await ops.detectMainBranch(g.dir, "trunk")).toBe("trunk");
    });

    it("resolveMain gives the branch's commit, or null without such a branch", async () => {
      expect(await ops.resolveMain(g.dir, "main")).toBe(second);
      expect(await ops.resolveMain(g.dir, "nope")).toBeNull();
    });

    it("isAncestor is false for a commit this machine does not have", async () => {
      expect(await ops.isAncestor(g.dir, first, "main")).toBe(true);
      expect(await ops.isAncestor(g.dir, second, first)).toBe(false);
      expect(await ops.isAncestor(g.dir, UNKNOWN_SHA, "main")).toBe(false);
    });

    it("mergeBase is null for unrelated histories and missing commits", async () => {
      expect(await ops.mergeBase(g.dir, first, second)).toBe(first);
      const unrelated = await g.git(["commit-tree", "HEAD^{tree}", "-m", "unrelated"]);
      expect(await ops.mergeBase(g.dir, second, unrelated)).toBeNull();
      expect(await ops.mergeBase(g.dir, second, UNKNOWN_SHA)).toBeNull();
    });

    it("worktreeProgress tells what a branch and its working tree add to main", async () => {
      const wt = await g.worktree("feat/progress");
      expect(await ops.worktreeProgress(wt, "main")).toEqual({ commits: 0, files: 0, changedMsAgo: null });
      writeFileSync(path.join(wt, "new.txt"), "x");
      const { changedMsAgo, ...counts } = await ops.worktreeProgress(wt, "main");
      expect(counts).toEqual({ commits: 0, files: 1 });
      expect(changedMsAgo).toBeLessThan(60_000);
    });

    it("diffStat counts files and lines", async () => {
      expect(await ops.diffStat(g.dir, first, second)).toEqual({ files: 2, insertions: 3, deletions: 1 });
    });

    it("addedLines lists the lines added between two commits", async () => {
      expect(await ops.addedLines(g.dir, first, second)).toEqual([
        { file: "a.txt", text: "2" },
        { file: "a.txt", text: "3" },
        { file: "dự án.txt", text: "xin chào" },
      ]);
    });

    it("commitMessages reads whole messages and honours its options", async () => {
      const both = [{ sha: second, message: "second\n\nwith a body" }];
      expect(await ops.commitMessages(g.dir, first, second)).toEqual(both);
      expect(await ops.commitMessages(g.dir, first, second, { exclude: ["main"] })).toEqual([]);

      const wt = await g.worktree("feat/merge");
      await g.git(["reset", "-q", "--hard", first], wt);
      await g.git(["merge", "-q", "--no-ff", "-m", "a merge", "main"], wt);
      const merge = await g.git(["rev-parse", "HEAD"], wt);
      expect((await ops.commitMessages(wt, first, merge)).map((c) => c.message)).toContain("a merge");
      expect(await ops.commitMessages(wt, first, merge, { noMerges: true })).toEqual(both);
    });

    it("trackedFiles lists files under their real names", async () => {
      expect((await ops.trackedFiles(g.dir)).sort()).toEqual(["README.md", "a.txt", "dự án.txt"]);
    });

    it("exec returns the exit code and both outputs", async () => {
      const r = await ops.exec({
        command: `node -e "process.stdout.write('out');process.stderr.write('err');process.exitCode=3"`,
        cwd: g.dir,
        shell: null,
        timeoutSec: 30,
      });
      expect(r).toMatchObject({ exitCode: 3, timedOut: false, aborted: false });
      expect(r.stdoutTail.trim()).toBe("out");
      expect(r.stderrTail.trim()).toBe("err");
    });

    it("exec stops a command at its timeout", async () => {
      const r = await ops.exec({ command: `node -e "setTimeout(()=>{},60000)"`, cwd: g.dir, shell: null, timeoutSec: 1 });
      expect(r).toMatchObject({ timedOut: true, aborted: false });
    });

    it("an aborted exec resolves within 3 s and leaves no child process", async () => {
      const wt = await g.worktree("feat/abort");
      const pidFile = path.join(wt, "pid.txt");
      const abort = new AbortController();
      const running = ops.exec(
        {
          command: `node -e "require('fs').writeFileSync('pid.txt',process.pid+';');setTimeout(()=>{},60000)"`,
          cwd: wt,
          shell: null,
          timeoutSec: 60,
        },
        abort.signal,
      );
      expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith(";"))).toBe(true);
      const pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
      expect(isGone(pid)).toBe(false);
      const at = Date.now();
      abort.abort();
      expect(await running).toMatchObject({ aborted: true, timedOut: false });
      expect(Date.now() - at).toBeLessThan(3000);
      expect(await until(() => isGone(pid), 2000)).toBe(true);
    });

    it("writeSkill replaces the skill's files, skillTrees reports it, removeSkill drops it", async () => {
      const has = async () => (await ops.skillTrees())["kit:alpha"];
      expect(await has()).toBeUndefined();
      const bin = Buffer.from([0, 1, 0xfe, 0xff]);
      await ops.writeSkill("kit", "alpha", [{ path: "SKILL.md", contentBase64: b64("# v1") }, { path: "old.txt", contentBase64: "" }], "tree1");
      await ops.writeSkill(
        "kit",
        "alpha",
        [
          { path: "SKILL.md", contentBase64: b64("# v2") },
          { path: "assets/font.bin", contentBase64: b64(bin) },
        ],
        "tree2",
      );
      expect(await has()).toBe("tree2");

      const dir = await ops.skillPath("kit", "alpha");
      expect(path.isAbsolute(dir)).toBe(true);
      expect(await ops.skillPath("kit", "alpha", "assets/font.bin")).toBe(path.join(dir, "assets", "font.bin"));
      expect(readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe("# v2");
      expect(readFileSync(path.join(dir, "assets", "font.bin")).equals(bin)).toBe(true);
      expect(existsSync(path.join(dir, "old.txt"))).toBe(false);

      await ops.removeSkill("kit", "alpha");
      expect(await has()).toBeUndefined();
      expect(existsSync(dir)).toBe(false);
    });

    it("refuses skill paths that leave the skill's folder", async () => {
      const files = [{ path: "../evil.txt", contentBase64: b64("x") }];
      await expect(ops.writeSkill("kit", "bad", files, "t")).rejects.toMatchObject({ code: "VALIDATION" });
      expect((await ops.skillTrees())["kit:bad"]).toBeUndefined();
      await expect(ops.skillPath("kit", "alpha", "../evil.txt")).rejects.toMatchObject({ code: "VALIDATION" });
      await expect(ops.skillPath("..", "alpha")).rejects.toMatchObject({ code: "VALIDATION" });
      await expect(ops.removeSkill("kit", "..")).rejects.toMatchObject({ code: "VALIDATION" });
    });
  });
}
