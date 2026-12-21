import { describe, expect, it } from "vitest";
import { HarnessError } from "../errors.js";
import { maskDatabaseUrl, withDbErrors } from "./client.js";

const URL_ = "postgresql://harness:secret@127.0.0.1:5434/harness";

async function mapped(err: unknown, url = URL_): Promise<unknown> {
  return withDbErrors(() => Promise.reject(err), url).catch((e: unknown) => e);
}

describe("withDbErrors", () => {
  it.each([
    ["ECONNRESET", { code: "ECONNRESET" }],
    ["57P01 admin shutdown", { code: "57P01" }],
    ["57P03 cannot connect now", { code: "57P03" }],
    ["SQLSTATE class 08", { code: "08006" }],
    ["ETIMEDOUT in the cause chain", new Error("query failed", { cause: { code: "ETIMEDOUT" } })],
    ["EAI_AGAIN", { code: "EAI_AGAIN" }],
    ["ENOTFOUND", { code: "ENOTFOUND" }],
    ["Prisma P1001", { code: "P1001", meta: { driverAdapterError: { cause: { kind: "DatabaseNotReachable" } } } }],
    ["Prisma P1017", { code: "P1017" }],
    ["adapter ConnectionClosed kind", { name: "DriverAdapterError", cause: { kind: "ConnectionClosed" } }],
    ["adapter postgres 57P02", { code: "P2010", meta: { driverAdapterError: { cause: { kind: "postgres", code: "57P02", originalCode: "57P02" } } } }],
    ["pg Connection terminated", new Error("Connection terminated unexpectedly")],
    ["pg could not connect", new Error("could not connect to server")],
  ])("maps %s to DB_UNAVAILABLE with the docker FIX", async (_label, err) => {
    const e = await mapped(err);
    expect(e).toBeInstanceOf(HarnessError);
    expect((e as HarnessError).code).toBe("DB_UNAVAILABLE");
    expect((e as HarnessError).fix).toContain("docker compose up -d harness-postgres");
    expect((e as HarnessError).why).not.toContain("secret");
  });

  it.each([
    ["a message that merely mentions connectedAt", new Error("column connectedAt does not exist")],
    ["a DriverAdapterError about a column named connection_id", { name: "DriverAdapterError", message: "connect: column connection_id missing" }],
    ["ECONNREFUSED only in a message", new Error("upstream said ECONNREFUSED once")],
    ["a unique violation", { code: "P2002" }],
  ])("passes %s through unchanged", async (_label, err) => {
    expect(await mapped(err)).toBe(err);
  });

  it("gives an authentication failure (P1000) the credentials FIX", async () => {
    const p1000 = {
      code: "P1000",
      meta: { driverAdapterError: { cause: { kind: "AuthenticationFailed", originalCode: "28P01", user: "harness" } } },
    };
    const e = (await mapped(p1000)) as HarnessError;
    expect(e).toBeInstanceOf(HarnessError);
    expect(e.code).toBe("DB_UNAVAILABLE");
    expect(e.fix).toContain("HARNESS_DATABASE_URL");
    expect(e.fix).toContain(".env");
    expect(e.fix).not.toContain("docker");
    expect(e.why).not.toContain("secret");
    expect(((await mapped({ code: "28P01" })) as HarnessError).fix).toContain("HARNESS_DATABASE_URL");
  });

  it("leaves HarnessErrors alone", async () => {
    const h = new HarnessError({ code: "NOT_FOUND", error: "e", why: "w", fix: "f" });
    expect(await mapped(h)).toBe(h);
  });
});

describe("maskDatabaseUrl", () => {
  it("masks a parseable password", () => {
    const m = maskDatabaseUrl(URL_);
    expect(m).not.toContain("secret");
    expect(m).toContain("***");
    expect(m).toContain("127.0.0.1:5434/harness");
  });

  it.each([
    "postgresql://harness:pa/ss@127.0.0.1:5434/harness",
    "postgresql://harness:p#ss?x@127.0.0.1:5434/harness",
    "postgresql://harness:12/pw@127.0.0.1:5434/harness",
    "postgresql://harness:s@c/ret@127.0.0.1:5434/harness",
  ])("does not leak a password URL cannot parse: %s", (url) => {
    const m = maskDatabaseUrl(url);
    for (const secret of ["pa/ss", "p#ss", "12/pw", "s@c/ret"]) expect(m).not.toContain(secret);
    expect(m).toContain("***@127.0.0.1:5434/harness");
  });

  it("masks a password query parameter, parseable or not", () => {
    expect(maskDatabaseUrl("postgresql://127.0.0.1:5434/harness?user=h&password=s3cret")).not.toContain("s3cret");
    const m = maskDatabaseUrl("postgresql://h:a/b@127.0.0.1:5434/harness?password=s3cret&x=1");
    expect(m).not.toContain("s3cret");
    expect(m).not.toContain("a/b");
    expect(m).toContain("x=1");
  });
});
