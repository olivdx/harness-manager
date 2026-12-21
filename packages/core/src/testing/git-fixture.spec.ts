import { expect, it } from "vitest";
import { createGitRepo } from "./git-fixture.js";

it("creates a repo, commits and adds a worktree in a path with spaces and unicode", async () => {
  const repo = await createGitRepo({ dirName: "hm repo dự án" });
  try {
    const sha = await repo.commit({ "a.txt": "1" }, "add a");
    const wt = await repo.worktree("feat/x");
    expect(await repo.git(["rev-parse", "HEAD"], wt)).toBe(sha);
  } finally {
    await repo.dispose();
  }
});

it("gives each fixture a unique root commit even when created in the same second", async () => {
  const [a, b] = await Promise.all([createGitRepo(), createGitRepo()]);
  try {
    const rootA = await a.git(["rev-list", "--max-parents=0", "HEAD"]);
    const rootB = await b.git(["rev-list", "--max-parents=0", "HEAD"]);
    expect(rootA).not.toBe(rootB);
  } finally {
    await a.dispose();
    await b.dispose();
  }
});
