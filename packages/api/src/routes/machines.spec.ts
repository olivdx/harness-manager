import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "@harness/core";
import { createTestDb, type TestDb } from "@harness/core/testing";
import { buildApp } from "../app.js";

const json = { "content-type": "application/json" };
const problem = { error: expect.any(String), fix: expect.any(String) };

let db: TestDb;
let harness: Harness;
let app: FastifyInstance;

async function inject(
  method: "GET" | "POST" | "DELETE",
  url: string,
  opts: { payload?: string | Record<string, unknown>; headers?: Record<string, string> } = {},
) {
  const headers = opts.headers ?? (method === "POST" ? json : undefined);
  const payload = opts.payload ?? (method === "POST" ? {} : undefined);
  const res = await app.inject({ method, url, payload, headers });
  return { status: res.statusCode, body: res.json(), text: res.body, cache: res.headers["cache-control"] };
}
const add = (name: string) => inject("POST", "/machines", { payload: { name } });
const count = () => db.prisma.machine.count();

beforeAll(async () => {
  db = await createTestDb();
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, allowKeyless: true });
  app = await buildApp(harness);
}, 120_000);
beforeEach(async () => {
  await db.prisma.machine.deleteMany({ where: { id: { not: "local" } } });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await app.close();
  await harness.shutdown();
  await db.dispose();
});

describe("machine routes", () => {
  it("shows a key only in the answer that issued it", async () => {
    const created = await add("laptop");
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ machine: expect.objectContaining({ name: "laptop", hasKey: true }), key: expect.stringMatching(/^hm_/) });
    expect(created.cache).toBe("no-store");
    const { id } = created.body.machine;

    const replaced = await inject("POST", `/machines/${id}/key`);
    expect(replaced.status).toBe(200);
    expect(replaced.body.machine.id).toBe(id);
    expect(replaced.body.key).not.toBe(created.body.key);
    expect(replaced.cache).toBe("no-store");
    expect((await harness.machines.authenticate(replaced.body.key))?.id).toBe(id);

    const listed = await inject("GET", "/machines");
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(2);
    for (const m of listed.body) {
      expect(Object.keys(m).sort()).toEqual([
        "connected",
        "connections",
        "createdAt",
        "hasKey",
        "holding",
        "id",
        "lastSeenAt",
        "name",
        "revokedAt",
      ]);
    }
    const { keyHash } = await db.prisma.machine.findUniqueOrThrow({ where: { id } });
    for (const secret of [created.body.key, replaced.body.key, keyHash]) expect(listed.text).not.toContain(secret);
    expect(created.text + replaced.text).not.toContain("keyHash");
  });

  it("revokes a machine and says which tasks were given back", async () => {
    const { id } = (await add("laptop")).body.machine;
    const revoked = await inject("DELETE", `/machines/${id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({
      machine: expect.objectContaining({ id, hasKey: false, revokedAt: expect.any(String) }),
      released: [],
    });
    expect(await inject("DELETE", `/machines/${id}`)).toMatchObject({ status: 409, body: problem });
    expect(await inject("POST", `/machines/${id}/key`)).toMatchObject({ status: 409, body: problem });
    expect(await inject("DELETE", "/machines/local")).toMatchObject({ status: 409, body: problem });
  });

  it("answers a bad, missing or duplicate name with 400 and an unknown id with 404", async () => {
    await add("laptop");
    for (const payload of [{ name: "laptop" }, { name: "" }, { name: 5 }, {}, "null"]) {
      expect(await inject("POST", "/machines", { payload })).toMatchObject({ status: 400, body: problem });
    }
    expect(await inject("POST", "/machines/nope/key")).toMatchObject({ status: 404, body: problem });
    expect(await inject("DELETE", "/machines/nope")).toMatchObject({ status: 404, body: problem });
  });

  it("refuses a foreign Origin, a non-JSON POST and a foreign Host, and changes nothing", async () => {
    const { body } = await add("laptop");
    const { id } = body.machine;
    const before = await count();
    const origin = { origin: "https://evil.example" };
    const plain = { "content-type": "text/plain" };
    for (const url of ["/machines", `/machines/${id}/key`]) {
      expect(await inject("POST", url, { headers: { ...json, ...origin } })).toMatchObject({ status: 403 });
      expect(await inject("POST", url, { payload: "{}", headers: plain })).toMatchObject({ status: 415 });
    }
    expect(await inject("DELETE", `/machines/${id}`, { headers: origin })).toMatchObject({ status: 403 });
    expect(await inject("GET", "/machines", { headers: { host: "evil.example" } })).toMatchObject({ status: 403 });
    expect(await count()).toBe(before);
    expect((await harness.machines.authenticate(body.key))?.id).toBe(id);
  });

  it("logs an unexpected error without its message", async () => {
    vi.spyOn(harness.machines, "create").mockRejectedValueOnce(new TypeError("cannot store hm_made-up"));
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const res = await add("laptop");
    const logged = write.mock.calls.map((c) => String(c[0])).join("");
    write.mockRestore();
    expect(res).toMatchObject({ status: 500, body: { error: "internal error" } });
    expect(logged).toContain("POST /machines → 500: TypeError");
    expect(logged).not.toContain("hm_made-up");
  });
});
