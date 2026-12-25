import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, HARNESS_TOOL_NAMES, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { ALL_TOOLS } from "./index.js";
import { invokeTool } from "./run-tool.js";
import type { ToolContext } from "./types.js";

let db: TestDb;
let harness: Harness;
let ctx: ToolContext;
const fixtures: GitFixture[] = [];

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  ctx = { harness, machine: harness.localMachine, resolveRepoRoot: async (a) => a!, reportProgress: async () => {} };
});

afterAll(async () => {
  await harness.shutdown();
  for (const f of fixtures) await f.dispose();
  await db.dispose();
});

const call = (name: string, args: unknown) => invokeTool(ALL_TOOLS, name, args, ctx);
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;

async function repoWithSession() {
  const f = await createGitRepo();
  fixtures.push(f);
  const init = await call("harness_init", { repoRoot: f.dir, name: "app" });
  expect(init.isError).toBeUndefined();
  await call("harness_get_context", { repoRoot: f.dir });
  return f;
}

describe("knowledge tools", () => {
  it("ALL_TOOLS names are unique, number 26 and match core's HARNESS_TOOL_NAMES", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(26);
    expect(new Set(names)).toEqual(new Set(HARNESS_TOOL_NAMES));
  });

  it("save_doc then get_doc round-trips a plan body; list_docs omits bodies and filters by kind", async () => {
    const f = await repoWithSession();
    const body = "# Plan\n\n- step one\n- step two\n";
    const saved = await call("harness_save_doc", {
      repoRoot: f.dir,
      kind: "plan",
      slug: "p1",
      title: "Plan one",
      body,
    });
    expect(saved.isError).toBeUndefined();
    await call("harness_save_doc", { repoRoot: f.dir, kind: "note", slug: "n1", title: "Note", body: "x" });

    const got = json(await call("harness_get_doc", { repoRoot: f.dir, slug: "p1" }));
    expect(got.body).toBe(body);
    expect(got.kind).toBe("plan");

    const all = json(await call("harness_list_docs", { repoRoot: f.dir }));
    expect(all.map((d: { slug: string }) => d.slug).sort()).toEqual(["n1", "p1"]);
    for (const d of all) expect(d).not.toHaveProperty("body");

    const plans = json(await call("harness_list_docs", { repoRoot: f.dir, kind: "plan" }));
    expect(plans.map((d: { slug: string }) => d.slug)).toEqual(["p1"]);
  });

  it("get_doc on a missing slug is an error", async () => {
    const f = await repoWithSession();
    const r = await call("harness_get_doc", { repoRoot: f.dir, slug: "nope" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("not found");
  });

  it("update_notes adds and removes issues and next steps", async () => {
    const f = await repoWithSession();
    const a = await call("harness_update_notes", {
      repoRoot: f.dir,
      addKnownIssues: ["flaky login", "slow build"],
      addNextSteps: ["write docs"],
    });
    expect(a.isError).toBeUndefined();
    expect(json(a).knownIssues).toEqual(["flaky login", "slow build"]);
    const b = await call("harness_update_notes", {
      repoRoot: f.dir,
      removeKnownIssues: ["flaky login"],
      removeNextSteps: ["write docs"],
    });
    expect(json(b).knownIssues).toEqual(["slow build"]);
    expect(json(b).nextSteps).toEqual([]);
  });

  it("add_decision then list_decisions; a duplicate key returns the error text", async () => {
    const f = await repoWithSession();
    const d = { repoRoot: f.dir, key: "use-pg", date: "2026-12-21", title: "Use Postgres", rationale: "JSONB" };
    expect((await call("harness_add_decision", d)).isError).toBeUndefined();
    const dup = await call("harness_add_decision", d);
    expect(dup.isError).toBe(true);
    expect(text(dup)).toContain('Decision "use-pg" already exists');

    const listed = json(await call("harness_list_decisions", { repoRoot: f.dir, limit: 5 }));
    expect(listed.map((x: { key: string }) => x.key)).toEqual(["use-pg"]);
    expect((await call("harness_list_decisions", { repoRoot: f.dir, limit: 0 })).isError).toBe(true);
  });

  it("upsert_agent keeps omitted optional fields on edit", async () => {
    const f = await repoWithSession();
    const first = await call("harness_upsert_agent", {
      repoRoot: f.dir,
      key: "reviewer",
      role: "Reviews code",
      model: "sonnet",
      tools: ["Read"],
      instructions: "v1",
    });
    expect(first.isError).toBeUndefined();
    const second = json(
      await call("harness_upsert_agent", { repoRoot: f.dir, key: "reviewer", role: "Reviews code", instructions: "v2" }),
    );
    expect(second).toMatchObject({ model: "sonnet", tools: ["Read"], instructions: "v2" });
  });

  it("writes require an open session; reads do not", async () => {
    const f = await createGitRepo();
    fixtures.push(f);
    await call("harness_init", { repoRoot: f.dir, name: "nosess" });
    const w = await call("harness_save_doc", { repoRoot: f.dir, kind: "note", slug: "a", title: "A", body: "b" });
    expect(w.isError).toBe(true);
    const r = await call("harness_list_docs", { repoRoot: f.dir });
    expect(r.isError).toBeUndefined();
    expect(json(r)).toEqual([]);
  });

  it("save_doc description steers agents away from writing files into the repo", () => {
    const d = ALL_TOOLS.find((t) => t.name === "harness_save_doc")!.description;
    expect(d).toMatch(/instead of/i);
    expect(d).toMatch(/spec/);
  });
});
