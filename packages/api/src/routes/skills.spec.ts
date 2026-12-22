import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, GitSkillFetcher, type Harness } from "@harness/core";
import { createGitRepo, createTestDb, type GitFixture, type TestDb } from "@harness/core/testing";
import { buildApp } from "../app.js";

let db: TestDb;
let harness: Harness;
let app: FastifyInstance;
let skillsDir: string;
let fixture: GitFixture;
const remotes = new Map<string, string>();

const ALPHA = "---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n";
const BETA = "---\nname: beta\ndescription: Beta skill\n---\n# Body\n";

const json = { "content-type": "application/json" };

async function inject(
  method: "GET" | "POST" | "DELETE",
  url: string,
  opts: { payload?: string | Record<string, unknown>; headers?: Record<string, string> } = {},
) {
  const res = await app.inject({
    method,
    url,
    payload: opts.payload,
    headers: opts.headers,
  });
  const body = res.body.length === 0 ? null : res.json();
  return { status: res.statusCode, body, headers: res.headers as Record<string, unknown> };
}

beforeAll(async () => {
  db = await createTestDb();
  skillsDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-api-skills-"));
  fixture = await createGitRepo();
  await fixture.commit(
    {
      "skills/alpha/SKILL.md": ALPHA,
      "skills/alpha/scripts/run.sh": "echo alpha\n",
      "skills/beta/SKILL.md": BETA,
    },
    "skills",
  );
  remotes.set("acme/kit", pathToFileURL(fixture.dir).href);
  const fetcher = new GitSkillFetcher({
    remoteUrl: (owner, repo) =>
      remotes.get(`${owner}/${repo}`) ?? pathToFileURL(path.join(os.tmpdir(), `hm-missing-${owner}-${repo}`)).href,
    timeoutMs: 20_000,
  });
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, skillFetcher: fetcher, skillsDir });
  app = await buildApp(harness);
}, 120_000);

afterAll(async () => {
  await app.close();
  await harness.shutdown();
  await fixture.dispose();
  await fs.rm(skillsDir, { recursive: true, force: true });
  await db.dispose();
});

describe("skill marketplace routes", () => {
  it("GET /skills/sources lists the seeded sources", async () => {
    const { status, body } = await inject("GET", "/skills/sources");
    expect(status).toBe(200);
    expect(body.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining(["superpowers", "anthropic"]));
  });

  it("POST /skills/sources adds a source, then maps duplicate, bad URL and unreachable repo", async () => {
    const created = await inject("POST", "/skills/sources", {
      payload: { url: "https://github.com/acme/kit" },
      headers: json,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "kit", owner: "acme", repo: "kit", path: "skills" });
    expect(created.body.entries.map((e: { name: string }) => e.name)).toEqual(["alpha", "beta"]);

    const again = await inject("POST", "/skills/sources", {
      payload: { url: "https://github.com/acme/kit" },
      headers: json,
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: expect.any(String), fix: expect.any(String) });

    const bad = await inject("POST", "/skills/sources", {
      payload: { url: "https://gitlab.com/a/b" },
      headers: json,
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toEqual(expect.any(String));

    const missing = await inject("POST", "/skills/sources", {
      payload: { url: "https://github.com/acme/nowhere" },
      headers: json,
    });
    expect(missing.status).toBe(502);
    expect(missing.body).toMatchObject({ error: expect.any(String), fix: expect.any(String) });
  });

  it("rejects a non-JSON POST and a disallowed Origin on POST and DELETE", async () => {
    const sources = await inject("GET", "/skills/sources");
    const kit = sources.body.find((s: { name: string }) => s.name === "kit");

    const plain = await inject("POST", "/skills/sources", {
      payload: "url=https://github.com/acme/kit",
      headers: { "content-type": "text/plain" },
    });
    expect(plain.status).toBe(415);
    expect(plain.body).toEqual({ error: "expected application/json" });

    const evilPost = await inject("POST", "/skills/sources", {
      payload: { url: "https://github.com/acme/kit" },
      headers: { ...json, origin: "https://evil.example" },
    });
    expect(evilPost.status).toBe(403);
    expect(evilPost.body).toEqual({ error: "forbidden origin" });

    const evilDelete = await inject("DELETE", `/skills/sources/${kit.id}`, {
      headers: { origin: "https://evil.example" },
    });
    expect(evilDelete.status).toBe(403);
    expect(evilDelete.body).toEqual({ error: "forbidden origin" });

    expect(evilPost.headers["access-control-allow-origin"]).toBeUndefined();
    expect(sources.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("previews, installs, updates, uninstalls and install-alls", async () => {
    const sources = await inject("GET", "/skills/sources");
    const kit = sources.body.find((s: { name: string }) => s.name === "kit");
    const commit = kit.catalogCommit as string;

    const entry = await inject("GET", `/skills/sources/${kit.id}/entry?dir=alpha`);
    expect(entry.status).toBe(200);
    expect(entry.body.body).toBe(ALPHA);

    const installed = await inject("POST", "/skills/install", {
      payload: { sourceId: kit.id, dir: "alpha", catalogCommit: commit },
      headers: json,
    });
    expect(installed.status).toBe(201);
    expect(installed.body.key).toBe("kit:alpha");

    const got = await inject("GET", "/skills/kit%3Aalpha");
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ key: "kit:alpha", body: ALPHA });

    const stale = await inject("POST", "/skills/kit%3Aalpha/update", {
      payload: { catalogCommit: "0".repeat(40) },
      headers: json,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: expect.any(String), fix: expect.any(String) });

    const removed = await inject("DELETE", "/skills/kit%3Aalpha");
    expect(removed.status).toBe(204);
    expect(removed.body).toBeNull();

    const gone = await inject("GET", "/skills/kit%3Aalpha");
    expect(gone.status).toBe(404);
    expect(gone.body).toMatchObject({ error: expect.any(String), fix: expect.any(String) });

    const all = await inject("POST", "/skills/install-all", {
      payload: { sourceId: kit.id, catalogCommit: commit },
      headers: json,
    });
    expect(all.status).toBe(201);
    expect(all.body.map((s: { key: string }) => s.key)).toEqual(["kit:alpha", "kit:beta"]);

    const listed = await inject("GET", "/skills");
    expect(listed.status).toBe(200);
    expect(listed.body.map((s: { key: string }) => s.key)).toEqual(expect.arrayContaining(["kit:alpha", "kit:beta"]));

    const refreshed = await inject("POST", `/skills/sources/${kit.id}/refresh`, { payload: {}, headers: json });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.id).toBe(kit.id);

    const blocked = await inject("DELETE", `/skills/sources/${kit.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ error: expect.any(String), fix: expect.any(String) });
  });
});