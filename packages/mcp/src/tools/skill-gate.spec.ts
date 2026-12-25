import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, GitSkillFetcher, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { PROMPTS } from "../prompts.js";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext } from "./types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
let skillsDir: string;
let remote: GitFixture;
let source: { id: string; catalogCommit: string | null };
const fixtures: GitFixture[] = [];

const PASS = `node -e "require('fs').accessSync('README.md')"`;
const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;
const ok = async (name: string, args: unknown) => {
  const r = await call(name, args);
  expect(r.isError, text(r)).toBeUndefined();
  return JSON.parse(text(r));
};
const fails = async (name: string, args: unknown) => {
  const r = await call(name, args);
  expect(r.isError, text(r)).toBe(true);
  return text(r);
};

beforeAll(async () => {
  db = await createTestDb();
  skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-skill-gate-"));
  remote = await createGitRepo();
  await remote.commit(
    {
      "skills/alpha/SKILL.md": "---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n",
      "skills/beta/SKILL.md": "---\nname: beta\ndescription: Beta skill\n---\n# Beta\n",
    },
    "skills",
  );
  harness = createHarness({
    prisma: db.prisma,
    databaseUrl: db.url,
    skillsDir,
    skillFetcher: new GitSkillFetcher({ remoteUrl: () => pathToFileURL(remote.dir).href }),
  });
  ctx = {
    harness,
    machine: harness.localMachine,
    resolveRepoRoot: async (a) => {
      if (!a) throw new Error("no root");
      return a;
    },
    reportProgress: async () => {},
  };
  source = await harness.skills.addSource({ url: "https://github.com/acme/kit" });
  await harness.skills.install({ sourceId: source.id, dir: "alpha", catalogCommit: source.catalogCommit! });
}, 120_000);

beforeEach(async () => {
  const beta = await db.prisma.skill.findUnique({ where: { key: "kit:beta" } });
  if (!beta) await harness.skills.install({ sourceId: source.id, dir: "beta", catalogCommit: source.catalogCommit! });
});

afterAll(async () => {
  await harness.shutdown();
  for (const f of [remote, ...fixtures]) await f.dispose();
  await fs.rm(skillsDir, { recursive: true, force: true });
  await db.dispose();
});

/** A ready repo and an open session in a worktree on feat/a. */
async function setup(config: Record<string, unknown> = {}) {
  const f = await createGitRepo();
  fixtures.push(f);
  await f.commit({ "README.md": "x" }, "readme");
  const repo = await ok("harness_init", { repoRoot: f.dir, name: "app", ...config });
  await db.prisma.repo.update({ where: { id: repo.id }, data: { status: "ready" } });
  const wt = await f.worktree("feat/a");
  await ok("harness_get_context", { repoRoot: wt });
  return { repoId: repo.id as string, wt };
}

const upsert = (wt: string, extra: Record<string, unknown> = {}) =>
  ok("harness_upsert_feature", { repoRoot: wt, key: "F01", behavior: "b", verification: PASS, ...extra });

async function claimed(requiredSkills: string[]) {
  const env = await setup();
  await upsert(env.wt, { requiredSkills });
  const claim = await ok("harness_claim_task", { repoRoot: env.wt, key: "F01" });
  return { ...env, claim, verify: { repoRoot: env.wt, key: "F01", waitSec: 60 } };
}

async function newSession(repoId: string, wt: string) {
  await db.prisma.session.updateMany({ where: { repoId, status: "open" }, data: { status: "abandoned", endedAt: new Date() } });
  await ok("harness_get_context", { repoRoot: wt });
}

describe("verify gate", () => {
  it("refuses until the required skill is loaded, then passes", async () => {
    const { repoId, wt, verify } = await claimed(["kit:alpha"]);
    const refused = await fails("harness_verify_feature", verify);
    expect(refused).toContain("kit:alpha");
    expect(refused).toContain("repoRoot");
    expect(await db.prisma.verificationRun.count({ where: { repoId } })).toBe(0);
    expect((await db.prisma.feature.findFirstOrThrow({ where: { repoId } })).state).toBe("active");

    // A call that resolves no worktree is not recorded in the session, so it does not count.
    await ok("harness_get_skill", { name: "kit:alpha" });
    await fails("harness_verify_feature", verify);

    await ok("harness_get_skill", { repoRoot: wt, name: "kit:alpha" });
    const r = await ok("harness_verify_feature", verify);
    expect(r.feature.state).toBe("passing");
    expect(r).not.toHaveProperty("warnings");
  }, 60_000);

  it("asks again in a new session, but not for a task that already passes", async () => {
    const { repoId, wt, verify } = await claimed(["kit:alpha"]);
    await ok("harness_get_skill", { repoRoot: wt, name: "kit:alpha" });
    await newSession(repoId, wt);
    expect(await fails("harness_verify_feature", verify)).toContain("kit:alpha");

    await ok("harness_get_skill", { repoRoot: wt, name: "kit:alpha" });
    expect((await ok("harness_verify_feature", verify)).feature.state).toBe("passing");
    await newSession(repoId, wt);
    expect((await ok("harness_verify_feature", verify)).run.status).toBe("passed");
  }, 60_000);

  it("warns about a required skill that was uninstalled, and does not block", async () => {
    const { verify } = await claimed(["kit:beta"]);
    await harness.skills.uninstall("kit:beta");
    const r = await ok("harness_verify_feature", verify);
    expect(r.feature.state).toBe("passing");
    expect(r.warnings).toEqual([expect.stringContaining("kit:beta")]);
  }, 60_000);

  it("leaves tasks without required skills alone", async () => {
    const { claim, verify } = await claimed([]);
    expect(claim).not.toHaveProperty("hint");
    expect((await ok("harness_verify_feature", verify)).feature.state).toBe("passing");
  }, 60_000);
});

describe("declaring required skills", () => {
  it("names them on claim and in the context", async () => {
    const { wt, claim } = await claimed(["kit:alpha"]);
    expect(claim.requiredSkills).toEqual(["kit:alpha"]);
    expect(claim.hint).toContain("harness_get_skill");
    expect((await ok("harness_get_context", { repoRoot: wt })).claim.requiredSkills).toEqual(["kit:alpha"]);
  });

  it("uses the repo's default unless the task says otherwise", async () => {
    const { wt } = await setup({ requiredSkills: ["kit:alpha"] });
    expect((await ok("harness_get_context", { repoRoot: wt })).repo.requiredSkills).toEqual(["kit:alpha"]);
    expect((await upsert(wt)).requiredSkills).toEqual(["kit:alpha"]);
    expect((await upsert(wt, { key: "F02", requiredSkills: [] })).requiredSkills).toEqual([]);
    await ok("harness_update_config", { repoRoot: wt, requiredSkills: ["kit:beta"] });
    expect((await upsert(wt, { key: "F03" })).requiredSkills).toEqual(["kit:beta"]);

    // The default outlives its skill: tasks can still be created and edited.
    await harness.skills.uninstall("kit:beta");
    expect((await upsert(wt, { key: "F04" })).requiredSkills).toEqual(["kit:beta"]);
    expect((await upsert(wt, { key: "F04", requiredSkills: ["kit:beta", "kit:alpha"] })).requiredSkills).toEqual(["kit:beta", "kit:alpha"]);
  });

  it("stores duplicates once and rejects unknown skills with a suggestion", async () => {
    const { wt } = await setup();
    expect((await upsert(wt, { requiredSkills: ["kit:alpha", "kit:alpha"] })).requiredSkills).toEqual(["kit:alpha"]);
    const base = { repoRoot: wt, key: "F02", behavior: "b", verification: PASS };
    expect(await fails("harness_upsert_feature", { ...base, requiredSkills: ["x:alpha"] })).toContain("kit:alpha");
    expect(await fails("harness_update_config", { repoRoot: wt, requiredSkills: ["x:alpha"] })).toContain("kit:alpha");
  });

  it("keeps the list on an edit that omits it and records a change", async () => {
    const { repoId, wt } = await setup();
    await upsert(wt, { requiredSkills: ["kit:alpha"] });
    expect((await upsert(wt)).requiredSkills).toEqual(["kit:alpha"]);
    const edits = () =>
      db.prisma.sessionEvent.count({
        where: { session: { repoId }, kind: "state_change", input: { path: ["requiredSkillsEdited"], equals: true } },
      });
    expect(await edits()).toBe(0);
    expect((await upsert(wt, { requiredSkills: [] })).requiredSkills).toEqual([]);
    expect(await edits()).toBe(1);
  });
});

describe("review fixes", () => {
  it("the start prompt tells an agent that resumes a claim to load its skills", () => {
    const start = PROMPTS.find((p) => p.name === "harness-start")!.render({});
    const resume = start.split("\n").find((l) => l.startsWith("2."))!;
    expect(resume).toContain("claim.requiredSkills");
    expect(resume).toContain("harness_get_skill");
  });

  it("an edit that omits the list does not undo a concurrent change to it", async () => {
    const { repoId, wt } = await setup();
    await upsert(wt);
    const stale = await db.prisma.feature.findFirstOrThrow({ where: { repoId } });
    const session = await db.prisma.session.findFirstOrThrow({ where: { repoId, status: "open" } });
    await upsert(wt, { requiredSkills: ["kit:alpha"] });
    // The edit was validated against the row as it was before that change.
    const features = harness.features as unknown as {
      applyEdit(existing: unknown, input: unknown, session: unknown, attempt: number): Promise<{ requiredSkills: unknown }>;
    };
    const edited = await features.applyEdit(stale, { key: "F01", behavior: "new", verification: PASS }, session, 1);
    expect(edited.requiredSkills).toEqual(["kit:alpha"]);
  });

  it("a config change that omits the default keeps it, and the tool says it can set it", async () => {
    const { wt } = await setup({ requiredSkills: ["kit:alpha"] });
    const repo = await ok("harness_update_config", { repoRoot: wt, description: "d" });
    expect(repo.requiredSkills).toEqual(["kit:alpha"]);
    expect(ALL_TOOLS.find((t) => t.name === "harness_update_config")!.description).toContain("required skills");
  });
});

describe("required skills of a source too large to list", () => {
  it("are listed for the repo's default and for the held task", async () => {
    const big = await db.prisma.skillSource.create({
      data: { name: "big", url: "https://github.com/acme/big", owner: "acme", repo: "big", ref: "main", path: "" },
    });
    for (const name of ["a", "b", "c"]) {
      await db.prisma.skill.create({
        data: { sourceId: big.id, key: `big:${name}`, dir: name, name, description: "x".repeat(15_000), body: "", commitSha: "c", treeSha: "t" },
      });
    }
    const { wt } = await setup({ requiredSkills: ["big:a"] });
    await upsert(wt, { requiredSkills: ["big:b"] });
    await ok("harness_claim_task", { repoRoot: wt, key: "F01" });
    const context = await ok("harness_get_context", { repoRoot: wt });
    expect(context.skills.map((s: { name: string }) => s.name)).toEqual(["big:a", "big:b", "kit:alpha", "kit:beta"]);
    expect(context.skillSources).toEqual([{ source: "big", count: 3 }]);
  });
});
