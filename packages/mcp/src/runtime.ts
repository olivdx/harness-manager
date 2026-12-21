import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { DEFAULT_DATABASE_URL, defaultMaxParallelRuns, normalizePath } from "@harness/core";

/**
 * The harness-manager checkout, derived from this module's own location:
 * three directories above the module's directory
 * (`<install>/packages/mcp/dist/harness-mcp.mjs` or `<install>/packages/mcp/src/index.ts`).
 */
export function resolveInstallDir(moduleUrl: string): string {
  const file = fileURLToPath(moduleUrl);
  return normalizePath(path.resolve(path.dirname(file), "..", "..", ".."));
}

export interface RuntimeEnv {
  databaseUrl: string;
  maxParallelRuns: number;
}

/** Load `<installDir>/.env` (existing env vars win) and resolve the runtime settings. */
export function loadRuntimeEnv(installDir: string): RuntimeEnv {
  loadEnv({ path: path.join(installDir, ".env"), override: false, quiet: true });
  const databaseUrl = process.env.HARNESS_DATABASE_URL || DEFAULT_DATABASE_URL;
  const raw = process.env.HARNESS_MAX_PARALLEL_RUNS;
  const maxParallelRuns = raw !== undefined && /^[1-9]\d*$/.test(raw.trim()) ? Number(raw.trim()) : defaultMaxParallelRuns();
  return { databaseUrl, maxParallelRuns };
}
