import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHarness, getPrisma, type Harness } from "@harness/core";
import { createTestDb, type TestDb } from "@harness/core/testing";
import { buildApp, isAllowedHost } from "./app.js";

let db: TestDb;
let harness: Harness;
let app: FastifyInstance;
let repoId: string;
let emptyRepoId: string;
let featureId: string;
let sessionId: string;
let runId: string;

async function get(url: string) {
  const res = await app.inject({ method: "GET", url });
  return { status: res.statusCode, body: res.json() };
}

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  app = await buildApp(harness);
  const p = db.prisma;
  const mk = (n: string) => p.repo.create({ data: { rootCommit: randomUUID(), name: n, localPath: `/tmp/${n}` } });
  repoId = (await mk("seeded")).id;
  emptyRepoId = (await mk("empty")).id;
  const f = await p.feature.create({
    data: { repoId, key: "F01", behavior: "does a thing", verification: "true", state: "active" },
  });
  featureId = f.id;
  sessionId = (
    await p.session.create({
      data: { repoId, worktreePath: "/tmp/seeded", branch: "b", startCommit: "abc", pid: 1 },
    })
  ).id;
  runId = (
    await p.verificationRun.create({
      data: {
        repoId,
        featureId,
        kind: "feature",
        status: "passed",
        command: "true",
        cwd: "/tmp/seeded",
        branch: "b",
        commitSha: "abc",
        dirty: false,
        finishedAt: new Date(),
      },
    })
  ).id;
  await p.document.create({ data: { repoId, kind: "spec", slug: "intro", title: "Intro", body: "# Hello body" } });
});

afterAll(async () => {
  await app.close();
  await harness.shutdown();
  await db.dispose();
});

describe("global routes", () => {
  it("/health reports ok and db", async () => {
    expect(await get("/health")).toEqual({ status: 200, body: { ok: true, db: true } });
  });
  it("/live returns an agents array", async () => {
    const { status, body } = await get("/live");
    expect(status).toBe(200);
    expect(Array.isArray(body.agents)).toBe(true);
    expect(Array.isArray(body.runs)).toBe(true);
  });
  it("/sessions/:id returns events; unknown → 404", async () => {
    const ok = await get(`/sessions/${sessionId}`);
    expect(ok.status).toBe(200);
    expect(ok.body.id).toBe(sessionId);
    expect(Array.isArray(ok.body.events)).toBe(true);
    expect(ok.body.startedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(await get("/sessions/nope")).toEqual({ status: 404, body: { error: "session not found" } });
  });
  it("/runs/:id returns featureKey; unknown → 404", async () => {
    const ok = await get(`/runs/${runId}`);
    expect(ok.status).toBe(200);
    expect(ok.body.featureKey).toBe("F01");
    expect(await get("/runs/nope")).toEqual({ status: 404, body: { error: "run not found" } });
  });
  it("/features/:id/timeline lists runs; unknown → 404", async () => {
    const ok = await get(`/features/${featureId}/timeline`);
    expect(ok.status).toBe(200);
    expect(ok.body).toHaveLength(1);
    expect(await get("/features/nope/timeline")).toEqual({ status: 404, body: { error: "feature not found" } });
  });
});

describe("repo routes", () => {
  it("/repos lists a seeded repo with counts", async () => {
    const { status, body } = await get("/repos");
    expect(status).toBe(200);
    const r = body.find((x: { id: string }) => x.id === repoId);
    expect(r).toMatchObject({ name: "seeded", tasksTotal: 1, tasksDone: 0, agentsLive: 1 });
  });
  it("/repos/:id returns detail; unknown → 404", async () => {
    const ok = await get(`/repos/${repoId}`);
    expect(ok.status).toBe(200);
    expect(ok.body.queue.active).toBe(1);
    expect(await get("/repos/nope")).toEqual({ status: 404, body: { error: "repo not found" } });
  });
  it("repo-scoped routes 404 for an unknown repo", async () => {
    for (const s of ["live", "features", "stats/runs", "notes", "decisions", "agents", "docs", "docs/intro", "sessions"]) {
      expect(await get(`/repos/nope/${s}`), s).toEqual({ status: 404, body: { error: "repo not found" } });
    }
  });
  it("an existing repo with no data returns empty/zeros", async () => {
    expect((await get(`/repos/${emptyRepoId}/features`)).body).toEqual([]);
    expect((await get(`/repos/${emptyRepoId}/sessions`)).body).toEqual([]);
    expect((await get(`/repos/${emptyRepoId}/decisions`)).body).toEqual([]);
    expect((await get(`/repos/${emptyRepoId}/agents`)).body).toEqual([]);
    expect((await get(`/repos/${emptyRepoId}/docs`)).body).toEqual([]);
    expect((await get(`/repos/${emptyRepoId}/notes`)).body).toMatchObject({ knownIssues: [], nextSteps: [], updatedAt: null });
    expect((await get(`/repos/${emptyRepoId}/live`)).body).toEqual({ agents: [], runs: [], readyToMerge: { total: 0, byRepo: {} } });
  });
  it("/repos/:id/features, sessions list seeded data", async () => {
    expect((await get(`/repos/${repoId}/features`)).body[0]).toMatchObject({ key: "F01", state: "active" });
    expect((await get(`/repos/${repoId}/sessions`)).body[0].id).toBe(sessionId);
    expect((await get(`/repos/${repoId}/live`)).body.agents).toHaveLength(1);
  });
  it("stats/runs defaults to 14 days and accepts 30", async () => {
    const d14 = await get(`/repos/${repoId}/stats/runs`);
    expect(d14.body).toHaveLength(14);
    expect(d14.body.reduce((n: number, d: { passed: number }) => n + d.passed, 0)).toBe(1);
    expect((await get(`/repos/${repoId}/stats/runs?days=30`)).body).toHaveLength(30);
    expect((await get(`/repos/${repoId}/stats/runs?days=14`)).body).toHaveLength(14);
  });
  it("stats/runs rejects other days with 400", async () => {
    for (const q of ["7", "abc", "14.0", "14&days=30", ""]) {
      expect(await get(`/repos/${repoId}/stats/runs?days=${q}`), q).toEqual({
        status: 400,
        body: { error: "days must be 14 or 30" },
      });
    }
  });
  it("docs list omits body; /docs/:slug includes it; unknown slug → 404", async () => {
    const list = await get(`/repos/${repoId}/docs`);
    expect(list.body[0].slug).toBe("intro");
    expect(list.body[0]).not.toHaveProperty("body");
    expect((await get(`/repos/${repoId}/docs/intro`)).body.body).toBe("# Hello body");
    expect(await get(`/repos/${repoId}/docs/zzz`)).toEqual({ status: 404, body: { error: "doc not found" } });
  });
  it("is GET-only", async () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"] as const) {
      expect((await app.inject({ method, url: "/repos" })).statusCode).toBe(404);
    }
  });
});

describe("unexpected errors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a throwing read method → bare 500, logged to stderr without the database password", async () => {
    vi.spyOn(harness.read, "listRepos").mockRejectedValueOnce(
      new Error("boom while reading postgresql://harness:s3cret-pw@x@harness-postgres:5432/harness"),
    );
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const res = await app.inject({ method: "GET", url: "/repos" });
    const logged = write.mock.calls.map((c) => String(c[0])).join("");
    write.mockRestore();

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal error" });
    expect(res.body).not.toContain("boom");
    expect(logged).toContain("GET /repos");
    expect(logged).toContain("boom while reading");
    expect(logged).not.toContain("s3cret-pw");
    expect(logged).not.toContain("pw@x");
    expect(logged).toContain("postgresql://***@harness-postgres:5432/harness");
  });
});

describe("Host allowlist (DNS rebinding)", () => {
  const withHost = (host: string) => app.inject({ method: "GET", url: "/health", headers: { host } });

  it("answers loopback names and the compose service name on any port", async () => {
    for (const host of ["localhost", "localhost:4000", "LOCALHOST:80", "127.0.0.1:4000", "[::1]:4000", "harness-api:4000"]) {
      expect((await withHost(host)).statusCode, host).toBe(200);
    }
    // Fastify inject's default Host (localhost:80) passes too: every other test relies on it.
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });

  it("refuses any other Host with 403", async () => {
    for (const host of ["evil.example", "evil.example:4000", "127.0.0.1.evil.example", "localhost.evil.example:4000", "harness-web:3000"]) {
      const res = await withHost(host);
      expect(res.statusCode, host).toBe(403);
      expect(res.json()).toEqual({ error: "forbidden host" });
    }
    expect((await app.inject({ method: "GET", url: "/repos", headers: { host: "evil.example" } })).statusCode).toBe(403);
  });

  it("isAllowedHost parses host[:port], bracketed IPv6 and refuses a missing or malformed Host", () => {
    expect(isAllowedHost("::1")).toBe(true);
    expect(isAllowedHost("[::1]")).toBe(true);
    expect(isAllowedHost("harness-api")).toBe(true);
    expect(isAllowedHost(undefined)).toBe(false);
    expect(isAllowedHost("")).toBe(false);
    expect(isAllowedHost("localhost:abc")).toBe(false);
    expect(isAllowedHost("[::1]x")).toBe(false);
    expect(isAllowedHost("[::2]:4000")).toBe(false);
  });
});

describe("database down", () => {
  it("/health stays 200 with db:false; other routes are 503 without leaking details", async () => {
    const url = "postgresql://harness:secret@127.0.0.1:1/harness";
    const prisma = getPrisma(url);
    const down = await buildApp(createHarness({ prisma, databaseUrl: url }));
    try {
      const health = await down.inject({ method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual({ ok: true, db: false });
      const repos = await down.inject({ method: "GET", url: "/repos" });
      expect(repos.statusCode).toBe(503);
      expect(repos.json()).toEqual({ error: "database unavailable" });
      expect(repos.body).not.toContain("secret");
    } finally {
      await down.close();
      await prisma.$disconnect();
    }
  });
});
