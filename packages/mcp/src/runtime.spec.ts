import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_DATABASE_URL, defaultMaxParallelRuns, normalizePath } from "@harness/core";
import { loadRuntimeEnv, resolveInstallDir } from "./runtime.js";

const KEYS = ["HARNESS_DATABASE_URL", "HARNESS_MAX_PARALLEL_RUNS"] as const;

describe("runtime", () => {
  const saved: Record<string, string | undefined> = {};
  let dir: string;

  beforeEach(async () => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    dir = await mkdtemp(path.join(tmpdir(), "hm-mcp-"));
  });
  afterEach(async () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("resolveInstallDir goes three directories above the module", () => {
    const url = pathToFileURL("/x/hm/packages/server/dist/harness-server.mjs").href;
    expect(resolveInstallDir(url)).toBe(normalizePath(path.resolve("/x/hm")));
  });

  it("reads DATABASE_URL from <installDir>/.env", async () => {
    await writeFile(path.join(dir, ".env"), "HARNESS_DATABASE_URL=postgresql://a@b:1/c\n");
    expect(loadRuntimeEnv(dir).databaseUrl).toBe("postgresql://a@b:1/c");
  });

  it("existing env vars win over .env", async () => {
    await writeFile(path.join(dir, ".env"), "HARNESS_DATABASE_URL=postgresql://a@b:1/c\n");
    process.env.HARNESS_DATABASE_URL = "postgresql://x@y:2/z";
    expect(loadRuntimeEnv(dir).databaseUrl).toBe("postgresql://x@y:2/z");
  });

  it("falls back to the default URL without .env", () => {
    expect(loadRuntimeEnv(dir).databaseUrl).toBe(DEFAULT_DATABASE_URL);
  });

  it("reads a valid maxParallelRuns", async () => {
    await writeFile(path.join(dir, ".env"), "HARNESS_MAX_PARALLEL_RUNS=4\n");
    expect(loadRuntimeEnv(dir).maxParallelRuns).toBe(4);
  });

  it.each(["abc", "0", "-1", "2.5"])("invalid maxParallelRuns %s falls back", async (v) => {
    await writeFile(path.join(dir, ".env"), `HARNESS_MAX_PARALLEL_RUNS=${v}\n`);
    expect(loadRuntimeEnv(dir).maxParallelRuns).toBe(defaultMaxParallelRuns());
  });
});
