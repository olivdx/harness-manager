import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessError } from "../errors.js";
import { createHarness, type Harness } from "../harness.js";
import { SecretCipher } from "../secrets/cipher.js";
import { createTestDb, type TestDb } from "../testing/index.js";

const VALUE = "made-up-token-123";
let db: TestDb;
let dir: string;
let keyFile: string;
let harness: Harness;
let now: Date;

async function failure(p: Promise<unknown>): Promise<HarnessError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(HarnessError);
  return e as HarnessError;
}

beforeAll(async () => {
  db = await createTestDb();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hm-secrets-"));
}, 120_000);
afterAll(async () => {
  await harness?.shutdown();
  await db.dispose();
  await fs.rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.prisma.secret.deleteMany();
  keyFile = path.join(dir, "secret.key");
  await fs.rm(keyFile, { force: true });
  now = new Date("2026-12-23T10:00:00.000Z");
  harness = createHarness({ prisma: db.prisma, databaseUrl: db.url, secretKeyFile: keyFile, now: () => now });
});

describe("SecretService", () => {
  it("creates and lists by name, without the value anywhere", async () => {
    const created = await harness.secrets.create({ name: "JIRA_TOKEN", description: " Jira ", value: VALUE });
    await harness.secrets.create({ name: "A_TOKEN", value: "another-value" });
    expect(created).toEqual({
      name: "JIRA_TOKEN",
      description: "Jira",
      readable: true,
      lastUsedAt: null,
      lastUsedIn: null,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
    expect((await harness.secrets.list()).map((s) => s.name)).toEqual(["A_TOKEN", "JIRA_TOKEN"]);
    const row = await db.prisma.secret.findUniqueOrThrow({ where: { name: "JIRA_TOKEN" } });
    expect(JSON.stringify(row)).not.toContain(VALUE);
    expect(JSON.stringify(row)).not.toContain(Buffer.from(VALUE).toString("base64"));
  });

  it("refuses a duplicate name and keeps the old value", async () => {
    await harness.secrets.create({ name: "JIRA_TOKEN", value: VALUE });
    const e = await failure(harness.secrets.create({ name: "JIRA_TOKEN", value: "second-value" }));
    expect(e.code).toBe("INVALID_STATE");
    expect(e.message).not.toContain("second-value");
    expect((await harness.secrets.reveal("JIRA_TOKEN", null)).value).toBe(VALUE);
  });

  it.each([
    ["jira", VALUE],
    ["1A", VALUE],
    ["A-B", VALUE],
    ["A".repeat(65), VALUE],
    ["A", ""],
    ["A", " \n "],
    ["A", "x".repeat(16385)],
    ["A", "đ".repeat(8193)],
  ])("rejects name %.10s with a value of bad shape or size", async (name, value) => {
    const e = await failure(harness.secrets.create({ name, value }));
    expect(e.code).toBe("VALIDATION");
    if (value.trim()) expect(e.message).not.toContain(value);
    expect(await db.prisma.secret.count()).toBe(0);
  });

  it("trims a one-line value and keeps a multi-line one as is", async () => {
    const pem = "-----BEGIN KEY-----\nabc\n-----END KEY-----\n";
    await harness.secrets.create({ name: "ONE", value: "  tok\r\n" });
    await harness.secrets.create({ name: "MANY", value: pem });
    expect((await harness.secrets.reveal("ONE", null)).value).toBe("tok");
    expect((await harness.secrets.reveal("MANY", null)).value).toBe(pem);
  });

  it("updates only what is given", async () => {
    await harness.secrets.create({ name: "A", description: "old", value: VALUE });
    expect((await harness.secrets.update("A", { description: "new" })).description).toBe("new");
    expect(await harness.secrets.reveal("A", null)).toEqual({ name: "A", description: "new", value: VALUE });
    await harness.secrets.update("A", { value: "next-value" });
    expect(await harness.secrets.reveal("A", null)).toEqual({ name: "A", description: "new", value: "next-value" });
    expect((await failure(harness.secrets.update("A", { value: "" }))).code).toBe("VALIDATION");
    expect((await failure(harness.secrets.update("B", { description: "x" }))).code).toBe("NOT_FOUND");
  });

  it("reveal records the last use and not an edit", async () => {
    const { updatedAt } = await harness.secrets.create({ name: "A", value: VALUE });
    now = new Date("2026-12-24T01:02:03.000Z");
    await harness.secrets.reveal("A", "meyfi-service");
    expect((await harness.secrets.list())[0]).toMatchObject({ lastUsedAt: now, lastUsedIn: "meyfi-service", updatedAt });
  });

  it("an edit while a value is being revealed keeps its own time", async () => {
    await harness.secrets.create({ name: "JIRA_TOKEN", value: VALUE });
    const edited = new Date("2030-01-01T00:00:00.000Z");
    const open = vi.spyOn(SecretCipher.prototype, "open").mockImplementationOnce(async () => {
      await db.prisma.secret.update({ where: { name: "JIRA_TOKEN" }, data: { description: "new", updatedAt: edited } });
      return VALUE;
    });
    try {
      expect((await harness.secrets.reveal("JIRA_TOKEN", "app")).value).toBe(VALUE);
    } finally {
      open.mockRestore();
    }
    expect(await db.prisma.secret.findUniqueOrThrow({ where: { name: "JIRA_TOKEN" } })).toMatchObject({
      description: "new",
      updatedAt: edited,
      lastUsedIn: null,
    });
  });

  it("updating a secret deleted meanwhile is NOT_FOUND", async () => {
    await harness.secrets.create({ name: "JIRA_TOKEN", value: VALUE });
    const real = SecretCipher.prototype.seal;
    const seal = vi.spyOn(SecretCipher.prototype, "seal").mockImplementationOnce(async function (this: SecretCipher, name, value) {
      await db.prisma.secret.deleteMany();
      return real.call(this, name, value);
    });
    try {
      expect((await failure(harness.secrets.update("JIRA_TOKEN", { value: "second-value" }))).code).toBe("NOT_FOUND");
    } finally {
      seal.mockRestore();
    }
  });

  it("names the existing secrets when one is unknown", async () => {
    await harness.secrets.create({ name: "JIRA_TOKEN", value: VALUE });
    const e = await failure(harness.secrets.reveal("JIRA", null));
    expect(e.code).toBe("NOT_FOUND");
    expect(e.fix).toContain("JIRA_TOKEN");
  });

  it("removes", async () => {
    await harness.secrets.create({ name: "A", value: VALUE });
    await harness.secrets.remove("A");
    expect(await harness.secrets.list()).toEqual([]);
    expect((await failure(harness.secrets.remove("A"))).code).toBe("NOT_FOUND");
  });

  it("values() gives readable secrets and does not count as a use", async () => {
    await harness.secrets.create({ name: "A", value: VALUE });
    expect(await harness.secrets.values()).toEqual([{ name: "A", value: VALUE }]);
    expect((await harness.secrets.list())[0]?.lastUsedAt).toBeNull();
  });

  it("another key: listed as unreadable until the value is entered again", async () => {
    await harness.secrets.create({ name: "OLD", value: VALUE });
    await fs.rm(keyFile);
    expect((await harness.secrets.list())[0]?.readable).toBe(false);
    await harness.secrets.create({ name: "NEW", value: "new-value" });
    const key = await fs.readFile(keyFile, "utf8");

    expect((await harness.secrets.list()).map((s) => [s.name, s.readable])).toEqual([["NEW", true], ["OLD", false]]);
    const e = await failure(harness.secrets.reveal("OLD", null));
    expect(e.code).toBe("INVALID_STATE");
    expect(e.fix).toContain("Secrets page");
    expect(await harness.secrets.values()).toEqual([{ name: "NEW", value: "new-value" }]);

    expect((await harness.secrets.update("OLD", { value: VALUE })).readable).toBe(true);
    expect((await harness.secrets.reveal("OLD", null)).value).toBe(VALUE);
    expect(await fs.readFile(keyFile, "utf8")).toBe(key);
  });
});
