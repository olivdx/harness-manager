import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import type { Repo } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { createTestDb, type TestDb } from "../testing/index.js";
import { KnowledgeService } from "./knowledge.js";

let db: TestDb;
let svc: KnowledgeService;

function deps(): HarnessDeps {
  return { prisma: db.prisma, databaseUrl: db.url, pid: process.pid, maxParallelRuns: 2, now: () => new Date() };
}
function newRepo(): Promise<Repo> {
  const id = randomUUID();
  return db.prisma.repo.create({ data: { projectKey: id, rootCommit: id, name: `r-${id}`, localPath: `/tmp/${id}` } });
}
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
  db = await createTestDb();
  svc = new KnowledgeService(deps());
}, 120_000);
afterAll(async () => {
  await db.dispose();
});

describe("decisions", () => {
  it("lists newest first and rejects a duplicate key", async () => {
    const repo = await newRepo();
    const base = { date: "2026-01-01", rationale: "because" };
    await svc.addDecision(repo, { ...base, key: "d1", title: "one" });
    await svc.addDecision(repo, { ...base, key: "d2", title: "two" });
    const list = await svc.listDecisions(repo.id);
    expect(list.map((d) => d.key)).toEqual(["d2", "d1"]);
    expect(await svc.listDecisions(repo.id, 1)).toHaveLength(1);
    expect(await codeOf(svc.addDecision(repo, { ...base, key: "d1", title: "again" }))).toBe("INVALID_STATE");
  });
});

describe("agents", () => {
  it("defaults tools on create and keeps omitted optionals on edit", async () => {
    const repo = await newRepo();
    const a = await svc.upsertAgent(repo, { key: "x", role: "r1", instructions: "i1" });
    expect(a.tools).toEqual([]);
    await svc.upsertAgent(repo, { key: "x", role: "r1", model: "m", tools: ["Read"], instructions: "i1" });
    const b = await svc.upsertAgent(repo, { key: "x", role: "r2", instructions: "i2" });
    expect(b).toMatchObject({ role: "r2", instructions: "i2", model: "m", tools: ["Read"] });
    expect(await svc.listAgents(repo.id)).toHaveLength(1);
  });
});

describe("docs", () => {
  it("saveDoc twice keeps one row with the new body; edit keeps omitted optionals", async () => {
    const repo = await newRepo();
    const first = await svc.saveDoc(repo, {
      kind: "spec",
      slug: "s",
      title: "T",
      body: "old",
      trigger: "when",
      featureKeys: ["F1"],
    });
    expect(first.featureKeys).toEqual(["F1"]);
    const second = await svc.saveDoc(repo, { kind: "spec", slug: "s", title: "T2", body: "new" });
    expect(second).toMatchObject({ body: "new", title: "T2", trigger: "when", featureKeys: ["F1"] });
    expect(await db.prisma.document.count({ where: { repoId: repo.id } })).toBe(1);
    const created = await svc.saveDoc(repo, { kind: "note", slug: "n", title: "N", body: "b" });
    expect(created.featureKeys).toEqual([]);
    expect((await svc.getDoc(repo.id, "s")).body).toBe("new");
    expect(await codeOf(svc.getDoc(repo.id, "missing"))).toBe("NOT_FOUND");
  });

  it("listDocs has no body and filters by kind", async () => {
    const repo = await newRepo();
    await svc.saveDoc(repo, { kind: "spec", slug: "a", title: "A", body: "x" });
    await svc.saveDoc(repo, { kind: "plan", slug: "b", title: "B", body: "y" });
    const all = await svc.listDocs(repo.id);
    expect(all).toHaveLength(2);
    expect(all[0]).not.toHaveProperty("body");
    expect(all[0]).toHaveProperty("trigger", null);
    expect((await svc.listDocs(repo.id, "plan")).map((d) => d.slug)).toEqual(["b"]);
  });
});

describe("notes", () => {
  it("getNotes returns an empty row when none exists", async () => {
    const repo = await newRepo();
    const n = await svc.getNotes(repo.id);
    expect(n).toMatchObject({ knownIssues: [], nextSteps: [] });
  });

  it("10 concurrent adds all land", async () => {
    const repo = await newRepo();
    await Promise.all(Array.from({ length: 10 }, (_, i) => svc.updateNotes(repo, { addNextSteps: [`s${i}`] })));
    const n = await svc.getNotes(repo.id);
    expect([...(n.nextSteps as string[])].sort()).toEqual(Array.from({ length: 10 }, (_, i) => `s${i}`).sort());
  });

  it("dedups adds, removes exact matches, and remove-then-add works", async () => {
    const repo = await newRepo();
    await svc.updateNotes(repo, { addKnownIssues: ["a", "b"], addNextSteps: ["x"] });
    await svc.updateNotes(repo, { addKnownIssues: ["a", "c"] });
    expect((await svc.getNotes(repo.id)).knownIssues).toEqual(["a", "b", "c"]);
    await svc.updateNotes(repo, { removeKnownIssues: ["b", "zzz"] });
    expect((await svc.getNotes(repo.id)).knownIssues).toEqual(["a", "c"]);
    await svc.updateNotes(repo, { removeNextSteps: ["x"] });
    expect((await svc.getNotes(repo.id)).nextSteps).toEqual([]);
    await svc.updateNotes(repo, { addNextSteps: ["x"] });
    expect((await svc.getNotes(repo.id)).nextSteps).toEqual(["x"]);
    const same = await svc.updateNotes(repo, { removeNextSteps: ["x"], addNextSteps: ["x"] });
    expect(same.nextSteps).toEqual(["x"]);
  });
});
