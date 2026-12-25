import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, GitSkillFetcher, OPERATING_RULES, UNMANAGED_RULES, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext } from "./types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
let skillsDir: string;
let remote: GitFixture;
const fixtures: GitFixture[] = [];
const FONT = Buffer.from([0x00, 0xff, 0x01]);
const ALPHA = "---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n";

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;

beforeAll(async () => {
  db = await createTestDb();
  skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-mcp-skills-"));
  remote = await createGitRepo();
  await remote.commit({ "skills/alpha/SKILL.md": ALPHA, "skills/alpha/scripts/run.sh": "echo alpha\n" }, "skills");
  await fs.writeFile(path.join(remote.dir, "skills/alpha/font.bin"), FONT);
  await remote.git(["add", "-A"]);
  await remote.git(["commit", "-q", "-m", "font"]);
  harness = createHarness({
    prisma: db.prisma,
    databaseUrl: db.url,
    skillsDir,
    skillFetcher: new GitSkillFetcher({ remoteUrl: () => pathToFileURL(remote.dir).href }),
  });
  ctx = { harness, machine: harness.localMachine, resolveRepoRoot: async (a) => a!, reportProgress: async () => {} };
  const src = await harness.skills.addSource({ url: "https://github.com/acme/kit" });
  await harness.skills.install({ sourceId: src.id, dir: "alpha", catalogCommit: src.catalogCommit! });
}, 120_000);

afterAll(async () => {
  await harness.shutdown();
  for (const f of [remote, ...fixtures]) await f.dispose();
  await fs.rm(skillsDir, { recursive: true, force: true });
  await db.dispose();
});

async function repo(register: boolean) {
  const f = await createGitRepo();
  fixtures.push(f);
  if (register) {
    expect((await call("harness_init", { repoRoot: f.dir, name: `app-${fixtures.length}` })).isError).toBeUndefined();
  }
  return f;
}

describe("skills in harness_get_context", () => {
  it("lists installed skills for an unregistered repo", async () => {
    const f = await repo(false);
    const ctxResult = json(await call("harness_get_context", { repoRoot: f.dir }));
    expect(ctxResult.managed).toBe(false);
    expect(ctxResult.skills).toEqual([{ name: "kit:alpha", description: "Alpha skill" }]);
    expect(ctxResult.skillSources).toEqual([]);
  });

  it("lists installed skills for a registered repo", async () => {
    const f = await repo(true);
    const ctxResult = json(await call("harness_get_context", { repoRoot: f.dir }));
    expect(ctxResult.managed).toBe(true);
    expect(ctxResult.skills).toEqual([{ name: "kit:alpha", description: "Alpha skill" }]);
    expect(ctxResult.skillSources).toEqual([]);
  });
});

describe("harness_get_skill", () => {
  it("returns the body, the folder on disk and the files, without a repo", async () => {
    const r = await call("harness_get_skill", { name: "kit:alpha" });
    expect(r.isError).toBeUndefined();
    const skill = json(r);
    expect(skill).toMatchObject({ name: "alpha", key: "kit:alpha", body: ALPHA, baseDir: path.join(skillsDir, "kit", "alpha") });
    expect(skill.files.map((f: { path: string }) => f.path)).toEqual(["SKILL.md", "font.bin", "scripts/run.sh"]);
    expect(skill.commitSha).toBe(await remote.git(["rev-parse", "HEAD"]));
  });

  it("suggests the installed name for an unknown source prefix", async () => {
    const r = await call("harness_get_skill", { name: "x:alpha" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("kit:alpha");
  });

  it("records the call in the session of a registered repo", async () => {
    const f = await repo(true);
    const session = json(await call("harness_get_context", { repoRoot: f.dir })).session;
    expect((await call("harness_get_skill", { repoRoot: f.dir, name: "kit:alpha" })).isError).toBeUndefined();
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: session.id, kind: "tool_call" } });
    expect(events.map((e) => e.name)).toContain("harness_get_skill");
  });

  it("works from an unregistered repo", async () => {
    const f = await repo(false);
    expect((await call("harness_get_skill", { repoRoot: f.dir, name: "kit:alpha" })).isError).toBeUndefined();
  });
});

describe("harness_search_skills", () => {
  it("finds installed skills by keyword, without a repo", async () => {
    const r = await call("harness_search_skills", { query: "alpha" });
    expect(r.isError).toBeUndefined();
    expect(json(r)).toEqual({ skills: [{ name: "kit:alpha", description: "Alpha skill" }], total: 1 });
  });

  it("filters by source", async () => {
    expect(json(await call("harness_search_skills", { query: "alpha", source: "other" }))).toEqual({ skills: [], total: 0 });
  });
});

describe("harness_get_skill_file", () => {
  it("returns a text file", async () => {
    const r = await call("harness_get_skill_file", { name: "kit:alpha", path: "scripts/run.sh" });
    expect(r.isError).toBeUndefined();
    expect(json(r)).toMatchObject({ path: "scripts/run.sh", isText: true, text: "echo alpha\n" });
  });

  it("points at the file on disk for a binary file", async () => {
    const r = await call("harness_get_skill_file", { name: "kit:alpha", path: "font.bin" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(path.join(skillsDir, "kit", "alpha", "font.bin"));
  });
});

describe("skill rules", () => {
  it("are part of the rules for registered and unregistered repos", () => {
    for (const rules of [OPERATING_RULES, UNMANAGED_RULES]) {
      expect(rules).toContain("## Skills");
      expect(rules).toContain("harness_get_skill_file");
      expect(rules).toContain("harness_search_skills");
      expect(rules).toContain("superpowers:brainstorming");
      expect(rules).toContain("an agent role's instructions");
    }
  });
});
