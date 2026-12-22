import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import { createGitRepo, type GitFixture } from "../testing/index.js";
import { GitSkillFetcher } from "./fetcher.js";

let fixture: GitFixture;
let fetcher: GitSkillFetcher;
let head: string;

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HarnessError) return e.code;
    throw e;
  }
  return "NO_ERROR";
}

beforeAll(async () => {
  fixture = await createGitRepo();
  head = await fixture.commit(
    { "skills/a/SKILL.md": "---\nname: a\ndescription: A\n---\nline one\nline two\n" },
    "add skill a",
  );
  await fixture.branch("feat/x");
  fetcher = new GitSkillFetcher({ remoteUrl: () => pathToFileURL(fixture.dir).href });
});

afterAll(async () => {
  await fixture.dispose();
});

describe("GitSkillFetcher.resolve", () => {
  it("uses the default branch and leaves the path open for a bare repo URL", async () => {
    expect(await fetcher.resolve("https://github.com/acme/kit")).toEqual({
      owner: "acme",
      repo: "kit",
      ref: "main",
      path: null,
    });
  });

  it("splits a ref containing a slash from the path", async () => {
    expect(await fetcher.resolve("https://github.com/acme/kit/tree/feat/x/skills")).toEqual({
      owner: "acme",
      repo: "kit",
      ref: "feat/x",
      path: "skills",
    });
  });

  it("rejects an unknown ref", async () => {
    expect(await codeOf(fetcher.resolve("https://github.com/acme/kit/tree/nope"))).toBe("VALIDATION");
  });
});

describe("GitSkillFetcher.checkout", () => {
  it("checks out the ref at its commit, reports tree SHAs and cleans up", async () => {
    const co = await fetcher.checkout({ owner: "acme", repo: "kit", ref: "main" });
    try {
      expect(co.commit).toBe(head);
      await expect(fs.stat(path.join(co.root, "skills/a/SKILL.md"))).resolves.toBeTruthy();
      expect(await co.treeSha("skills/a")).toBe(await fixture.git(["rev-parse", "HEAD:skills/a"]));
      expect(await co.treeSha("")).toBe(await fixture.git(["rev-parse", "HEAD^{tree}"]));
    } finally {
      await co.dispose();
    }
    await expect(fs.stat(co.root)).rejects.toThrow();
  });

  it("keeps LF under autocrlf", async () => {
    const saved = { ...process.env };
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "core.autocrlf";
    process.env.GIT_CONFIG_VALUE_0 = "true";
    try {
      const co = await fetcher.checkout({ owner: "acme", repo: "kit", ref: "main" });
      try {
        const text = await fs.readFile(path.join(co.root, "skills/a/SKILL.md"), "utf8");
        expect(text).toContain("line one\nline two\n");
        expect(text).not.toContain("\r\n");
      } finally {
        await co.dispose();
      }
    } finally {
      for (const k of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe("unreachable sources", () => {
  it("fails with SOURCE_UNAVAILABLE instead of hanging", async () => {
    const missing = pathToFileURL(path.join(os.tmpdir(), `hm-missing-${Date.now()}`)).href;
    const gone = new GitSkillFetcher({ remoteUrl: () => missing, timeoutMs: 20_000 });
    expect(await codeOf(gone.resolve("https://github.com/acme/gone"))).toBe("SOURCE_UNAVAILABLE");
    expect(await codeOf(gone.checkout({ owner: "acme", repo: "gone", ref: "main" }))).toBe("SOURCE_UNAVAILABLE");
  });
});
