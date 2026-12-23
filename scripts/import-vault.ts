// pnpm secrets:import-vault [<NAME> ... | --all] — copies secrets of vault-mcp into the running harness server.
// Reads the vault file, never writes it, and never prints a value.
// Logic and tests: scripts/lib/import-vault.ts, packages/core/src/secrets/vault-file.ts.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
// By path: the root package does not depend on @harness/core.
import { parseVaultFile } from "../packages/core/src/secrets/vault-file.js";
import { importVault, parseImportArgs, USAGE, type ImportedSecret } from "./lib/import-vault.js";
import { healthUrl, portFromEnv } from "./lib/server-task.js";

const TIMEOUT_MS = 10_000;

async function request(url: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error(`the harness server did not answer at ${url}; check it with "pnpm server:status"`);
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const error = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof error === "string" ? error : `the harness server answered HTTP ${res.status}`);
  }
  return body;
}

async function main(): Promise<number> {
  const args = parseImportArgs(process.argv.slice(2));
  if (!args) {
    console.error(USAGE);
    return 1;
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  // Same source as the server: <install>/.env, existing variables win, then HARNESS_SERVER_PORT.
  loadEnv({ path: resolve(root, ".env"), override: false, quiet: true });
  const url = `${healthUrl(portFromEnv(process.env.HARNESS_SERVER_PORT))}/secrets`;

  const file = join(process.env.VAULT_MCP_HOME?.trim() || join(homedir(), ".vault-mcp"), "secrets.yaml");
  const text = await readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
    throw new Error(`cannot read the vault file ${file} (${e.code})`);
  });
  const entries = parseVaultFile(text);

  const secrets = await request(url);
  if (!Array.isArray(secrets)) throw new Error(`unexpected answer from ${url}`);

  return importVault({
    names: args.names,
    entries,
    existing: (secrets as Array<{ name: string }>).map((s) => s.name),
    post: async (e: ImportedSecret) => {
      await request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(e),
      });
    },
    log: (line) => void process.stdout.write(`${line}\n`),
  });
}

try {
  process.exitCode = await main();
} catch (e) {
  console.error(`secrets:import-vault: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
