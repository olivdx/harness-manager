import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, normalizePath, OPERATING_RULES, UNMANAGED_RULES, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext } from "./types.js";

const VALUE = "made-up-token-123";
let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
let dir: string;
const fixtures: GitFixture[] = [];

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;
const lastUsedIn = async () => (await db.prisma.secret.findUniqueOrThrow({ where: { name: "JIRA_TOKEN" } })).lastUsedIn;

beforeAll(async () => {
  db = await createTestDb();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-mcp-secrets-"));
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(dir, "secret.key") });
  ctx = {
    harness,
    resolveRepoRoot: async (a) => {
      if (a === undefined) throw new Error("no root");
      return a;
    },
    reportProgress: async () => {},
  };
}, 120_000);

afterAll(async () => {
  await harness?.shutdown();
  for (const f of fixtures) await f.dispose();
  await fs.rm(dir, { recursive: true, force: true });
  await db.dispose();
});

beforeEach(async () => {
  await db.prisma.secret.deleteMany();
  await harness.secrets.create({ name: "JIRA_TOKEN", description: "Jira", value: VALUE });
});

async function repo(name?: string): Promise<GitFixture> {
  const f = await createGitRepo();
  fixtures.push(f);
  if (name) expect((await call("harness_init", { repoRoot: f.dir, name })).isError).toBeUndefined();
  return f;
}

describe("harness_get_secret", () => {
  it("returns the value in a registered repo without a session, and records the repo", async () => {
    const f = await repo("app-one");
    const r = await call("harness_get_secret", { repoRoot: f.dir, name: "JIRA_TOKEN" });
    expect(json(r)).toEqual({ name: "JIRA_TOKEN", description: "Jira", value: VALUE });
    expect(await lastUsedIn()).toBe("app-one");
    expect(await db.prisma.session.count({ where: { repo: { name: "app-one" } } })).toBe(0);
  });

  it("records the folder of an unregistered repo", async () => {
    const f = await repo();
    expect(json(await call("harness_get_secret", { repoRoot: f.dir, name: "JIRA_TOKEN" })).value).toBe(VALUE);
    expect(await lastUsedIn()).toBe(normalizePath(f.dir));
  });

  it("works outside git and without a repoRoot", async () => {
    for (const args of [{ repoRoot: dir }, {}]) {
      expect(json(await call("harness_get_secret", { ...args, name: "JIRA_TOKEN" })).value).toBe(VALUE);
      expect(await lastUsedIn()).toBeNull();
    }
  });

  it("shows the call in the session timeline, without the value", async () => {
    const f = await repo("app-two");
    const session = json(await call("harness_get_context", { repoRoot: f.dir })).session;
    await call("harness_get_secret", { repoRoot: f.dir, name: "JIRA_TOKEN" });
    const events = await db.prisma.sessionEvent.findMany({ where: { sessionId: session.id, name: "harness_get_secret" } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "tool_call", ok: true, input: { name: "JIRA_TOKEN" } });
    expect(JSON.stringify(await db.prisma.sessionEvent.findMany())).not.toContain(VALUE);
  });

  it("lists the existing names for an unknown one", async () => {
    const r = await call("harness_get_secret", { name: "GITLAB_TOKEN" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("JIRA_TOKEN");
  });

  it("does not repeat or record a value passed as the name by mistake", async () => {
    const f = await repo("app-three");
    await call("harness_get_context", { repoRoot: f.dir });
    const r = await call("harness_get_secret", { repoRoot: f.dir, name: VALUE });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain(VALUE);
    expect(JSON.stringify(await db.prisma.sessionEvent.findMany())).not.toContain(VALUE);
  });

  it("is the only secret tool: agents cannot write secrets", () => {
    expect(ALL_TOOLS.map((t) => t.name).filter((n) => n.includes("secret"))).toEqual(["harness_get_secret"]);
  });
});

describe("secret rules", () => {
  it("are part of the rules for registered and unregistered repos", () => {
    for (const rules of [OPERATING_RULES, UNMANAGED_RULES]) {
      expect(rules).toContain("## Secrets");
      expect(rules).toContain("harness_get_secret");
      expect(rules).toContain("Only the user adds, changes or deletes secrets");
    }
  });
});
