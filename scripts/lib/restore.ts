// gunzip a backup -> psql in the compose postgres container (single transaction, stop on first error).
import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { backup } from "./backup.js";

export const USAGE =
  "Usage: pnpm db:restore <backups/harness-YYYYMMDD-HHmm.sql.gz> [--db <name>]  (default: the live database, POSTGRES_DB of harness-postgres; a safety backup is taken first)";

/** Plain identifier only: psql reads anything else (dbname=x, URIs, options) as a connection string. */
const DB_NAME = /^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/;

const EXEC = ["docker", "compose", "exec", "-T", "harness-postgres"] as const;

/** Prints the container's POSTGRES_DB: the live database compose created from HARNESS_PG_DB (default harness). */
export const LIVE_DB_COMMAND: readonly string[] = [...EXEC, "sh", "-c", 'printf %s "$POSTGRES_DB"'];

/** psql as the container's own POSTGRES_USER; the target database is passed as "$1", never spliced into the script. */
export function restoreCommand(db: string): string[] {
  return [
    ...EXEC,
    "sh",
    "-c",
    'exec psql -U "$POSTGRES_USER" -v ON_ERROR_STOP=1 --single-transaction -d "$1"',
    "sh",
    db,
  ];
}

export interface RestoreDeps {
  /** Name of the live database (the default target). */
  liveDb(): Promise<string>;
  /** Writes a backup of the live database (db:backup) and returns where it went. */
  backup(): Promise<{ file: string; size: number }>;
  /** Streams the gunzipped file into psql on `db`; resolves with psql's exit code. */
  psql(db: string, file: string): Promise<number>;
  log(line: string): void;
  error(line: string): void;
}

/** `<file> [--db <name>]`, in any order; null when the file or the --db name is missing. */
export function parseRestoreArgs(argv: string[]): { file: string; db?: string } | null {
  let file: string | undefined;
  let db: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--db") {
      db = argv[++i] ?? "";
      if (db === "") return null;
    } else if (!file) {
      file = a;
    }
  }
  if (!file) return null;
  return db === undefined ? { file } : { file, db };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Fully decompresses the file, so a truncated or corrupt gzip never reaches psql (which would commit a partial restore). */
async function checkGzip(file: string): Promise<void> {
  await pipeline(createReadStream(file), createGunzip(), new Writable({ write: (_c, _e, cb) => cb() }));
}

/**
 * Restores `file` into `db`, or by default into the live database. Restoring into the live
 * database (by default or by naming it) first takes a safety backup and aborts if that fails.
 * Resolves with the process exit code.
 */
export async function restore(opts: { file: string; db?: string }, deps: RestoreDeps): Promise<number> {
  const { file } = opts;
  if (!existsSync(file)) {
    deps.error(`db:restore: file not found: ${file}`);
    deps.error(USAGE);
    return 1;
  }
  if (opts.db !== undefined && !DB_NAME.test(opts.db)) {
    deps.error(`db:restore: invalid database name: ${opts.db}`);
    return 1;
  }
  try {
    await checkGzip(file);
  } catch (err) {
    deps.error(`db:restore: ${file} is not a valid gzip file (${message(err)}); nothing was restored`);
    return 1;
  }

  let live: string;
  try {
    live = (await deps.liveDb()).trim();
    if (!live) throw new Error("POSTGRES_DB is empty in harness-postgres");
  } catch (err) {
    deps.error(`db:restore: cannot read the live database name from harness-postgres (${message(err)}); nothing was restored`);
    return 1;
  }
  const target = opts.db ?? live;

  let safety: { file: string; size: number } | undefined;
  if (target === live) {
    deps.log(`db:restore: "${target}" is the live database: taking a safety backup first`);
    try {
      safety = await deps.backup();
    } catch (err) {
      deps.error(`db:restore: safety backup failed (${message(err)}); nothing was restored`);
      return 1;
    }
    deps.log(`db:restore: safety backup written to ${safety.file} (${safety.size} bytes)`);
  }

  let code: number;
  try {
    code = await deps.psql(target, file);
  } catch (err) {
    deps.error(`db:restore: ${message(err)}`);
    code = 1;
  }
  if (code !== 0) {
    deps.error(`db:restore failed (psql exit code ${code})${safety ? `; the safety backup is ${safety.file}` : ""}`);
    return 1;
  }
  deps.log(`restored ${file} into database "${target}"${safety ? ` (safety backup: ${safety.file})` : ""}`);
  return 0;
}

/** Runs a command and resolves with its exit code and stdout (stderr passes through). */
function run(command: readonly string[]): Promise<{ code: number; stdout: string }> {
  const [cmd, ...args] = command;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd!, args, { stdio: ["ignore", "pipe", "inherit"] });
    let stdout = "";
    child.stdout!.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}

async function psqlRestore(db: string, file: string): Promise<number> {
  const [cmd, ...args] = restoreCommand(db);
  const child = spawn(cmd!, args, { stdio: ["pipe", "inherit", "inherit"] });
  const exited = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
  const exit = exited.then(
    (code) => ({ code }),
    (error: unknown) => ({ error }),
  );
  let pipeError: unknown;
  try {
    await pipeline(createReadStream(file), createGunzip(), child.stdin!);
  } catch (err) {
    // EPIPE is expected when psql aborts early; its exit code carries that failure.
    if ((err as NodeJS.ErrnoException).code !== "EPIPE") pipeError = err;
  }
  const result = await exit;
  if ("error" in result) throw new Error(`cannot run ${cmd}: ${message(result.error)}`);
  if (pipeError !== undefined) throw new Error(`input stream error: ${message(pipeError)}`);
  return result.code;
}

/** The real runners: Docker for psql and the live name, db:backup for the safety backup. */
export const realDeps: RestoreDeps = {
  liveDb: async () => {
    const r = await run(LIVE_DB_COMMAND);
    if (r.code !== 0) throw new Error(`docker compose exec exited with code ${r.code}`);
    return r.stdout;
  },
  backup: () => backup(),
  psql: psqlRestore,
  log: (l) => console.log(l),
  error: (l) => console.error(l),
};
