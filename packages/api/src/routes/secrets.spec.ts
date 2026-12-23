import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "@harness/core";
import { createTestDb, type TestDb } from "@harness/core/testing";
import { buildApp } from "../app.js";

const VALUE = "made-up-token-0001";
const OTHER = "made-up-token-0002";
const json = { "content-type": "application/json" };

let db: TestDb;
let harness: Harness;
let app: FastifyInstance;
let keyDir: string;
/** Every response body of the current test. */
let bodies: string[] = [];

async function inject(
  method: "GET" | "POST" | "DELETE",
  url: string,
  opts: { payload?: string | Record<string, unknown>; headers?: Record<string, string> } = {},
) {
  const headers = opts.headers ?? (method === "POST" ? json : undefined);
  const res = await app.inject({ method, url, payload: opts.payload, headers });
  bodies.push(res.body);
  return { status: res.statusCode, body: res.body.length === 0 ? null : res.json() };
}

const add = (name: string, value = VALUE, description?: string) =>
  inject("POST", "/secrets", { payload: { name, value, description } });

const stored = async () => Object.fromEntries((await harness.secrets.values()).map((s) => [s.name, s.value]));

beforeAll(async () => {
  db = await createTestDb();
  keyDir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-api-secrets-"));
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: path.join(keyDir, "secret.key") });
  app = await buildApp(harness);
}, 120_000);

beforeEach(async () => {
  bodies = [];
  await db.prisma.secret.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const body of bodies) {
    expect(body).not.toContain("made-up-token");
    expect(body).not.toContain("ciphertext");
  }
});

afterAll(async () => {
  await app.close();
  await harness.shutdown();
  await fs.rm(keyDir, { recursive: true, force: true });
  await db.dispose();
});

describe("secret routes", () => {
  it("adds, lists, edits and deletes a secret", async () => {
    const created = await add("JIRA_TOKEN", VALUE, "Jira");
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "JIRA_TOKEN", description: "Jira", readable: true, lastUsedAt: null });

    const listed = await inject("GET", "/secrets");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([created.body]);
    expect(Object.keys(listed.body[0]).sort()).toEqual([
      "createdAt",
      "description",
      "lastUsedAt",
      "lastUsedIn",
      "name",
      "readable",
      "updatedAt",
    ]);

    const described = await inject("POST", "/secrets/JIRA_TOKEN", { payload: { description: "Jira, read only" } });
    expect(described.status).toBe(200);
    expect(described.body.description).toBe("Jira, read only");
    expect(await stored()).toEqual({ JIRA_TOKEN: VALUE });

    const replaced = await inject("POST", "/secrets/JIRA_TOKEN", { payload: { value: OTHER } });
    expect(replaced.status).toBe(200);
    expect(replaced.body.description).toBe("Jira, read only");
    expect(await stored()).toEqual({ JIRA_TOKEN: OTHER });

    expect(await inject("DELETE", "/secrets/JIRA_TOKEN")).toEqual({ status: 204, body: null });
    expect((await inject("GET", "/secrets")).body).toEqual([]);
  });

  it("maps a duplicate to 409, a bad or missing field to 400 and an unknown name to 404", async () => {
    await add("JIRA_TOKEN");
    const problem = { error: expect.any(String), fix: expect.any(String) };

    expect(await add("JIRA_TOKEN", OTHER)).toEqual({ status: 409, body: problem });
    expect(await stored()).toEqual({ JIRA_TOKEN: VALUE });
    expect(await add("jira-token")).toEqual({ status: 400, body: problem });
    expect(await inject("POST", "/secrets", { payload: { name: "NO_VALUE" } })).toEqual({ status: 400, body: problem });
    expect(await inject("POST", "/secrets", { payload: "null" })).toEqual({ status: 400, body: problem });
    expect(await inject("POST", "/secrets/NOPE", { payload: { value: VALUE } })).toEqual({ status: 404, body: problem });
    expect(await inject("DELETE", "/secrets/NOPE")).toEqual({ status: 404, body: problem });
  });

  it("answers a body that is not valid JSON without quoting it", async () => {
    expect(await inject("POST", "/secrets", { payload: `{"value":"${VALUE}` })).toEqual({
      status: 400,
      body: { error: "bad request" },
    });
  });

  it("refuses a foreign Origin, a non-JSON POST and a foreign Host, and changes nothing", async () => {
    await add("JIRA_TOKEN");
    const payload = { name: "EVIL", value: VALUE };
    const origin = { origin: "https://evil.example" };
    const forbidden = { status: 403, body: { error: "forbidden origin" } };

    expect(await inject("POST", "/secrets", { payload, headers: { ...json, ...origin } })).toEqual(forbidden);
    expect(await inject("POST", "/secrets/JIRA_TOKEN", { payload, headers: { ...json, ...origin } })).toEqual(forbidden);
    expect(await inject("DELETE", "/secrets/JIRA_TOKEN", { headers: origin })).toEqual(forbidden);

    for (const url of ["/secrets", "/secrets/JIRA_TOKEN"]) {
      const plain = await inject("POST", url, {
        payload: JSON.stringify(payload),
        headers: { "content-type": "text/plain" },
      });
      expect(plain).toEqual({ status: 415, body: { error: "expected application/json" } });
    }

    const host = { host: "evil.example" };
    const badHost = { status: 403, body: { error: "forbidden host" } };
    expect(await inject("GET", "/secrets", { headers: host })).toEqual(badHost);
    expect(await inject("POST", "/secrets", { payload, headers: { ...json, ...host } })).toEqual(badHost);
    expect(await inject("DELETE", "/secrets/JIRA_TOKEN", { headers: host })).toEqual(badHost);

    expect(await stored()).toEqual({ JIRA_TOKEN: VALUE });
  });

  it("logs an unexpected error without its message, which could quote the value", async () => {
    const boom = Object.assign(new TypeError(`cannot store\n  ${VALUE}`), { code: "P2099" });
    vi.spyOn(harness.secrets, "create").mockRejectedValueOnce(boom);
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const res = await add("JIRA_TOKEN");
    const logged = write.mock.calls.map((c) => String(c[0])).join("");
    write.mockRestore();

    expect(res).toEqual({ status: 500, body: { error: "internal error" } });
    expect(logged).toContain("POST /secrets → 500: TypeError P2099");
    expect(logged).toContain("secrets.spec.ts");
    expect(logged).not.toContain("made-up-token");
  });

  it("answers 503 while the database is down", async () => {
    vi.spyOn(harness.secrets, "list").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );
    expect(await inject("GET", "/secrets")).toEqual({ status: 503, body: { error: "database unavailable" } });
  });
});
