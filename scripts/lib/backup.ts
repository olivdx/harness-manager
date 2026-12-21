// pg_dump (inside the compose postgres container) -> gzip -> backups/harness-YYYYMMDD-HHmm.sql.gz
import { spawn } from "node:child_process";
import { mkdirSync, statSync, type WriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

/**
 * Runs pg_dump in the container with the container's own POSTGRES_USER / POSTGRES_DB, which compose
 * sets from HARNESS_PG_USER / HARNESS_PG_DB: the host never needs to know the credentials.
 */
export const DUMP_COMMAND: readonly string[] = [
  "docker",
  "compose",
  "exec",
  "-T",
  "harness-postgres",
  "sh",
  "-c",
  'exec pg_dump -U "$POSTGRES_USER" --clean --if-exists "$POSTGRES_DB"',
];

export interface BackupOptions {
  /** Default "backups" (relative to the current directory: the repo root under `pnpm db:backup`). */
  dir?: string;
  /** Names the file; default now. */
  now?: Date;
  /** The dump command and its arguments; default DUMP_COMMAND. Tests inject their own. */
  command?: readonly string[];
}

export interface BackupResult {
  file: string;
  size: number;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** harness-YYYYMMDD-HHmm.sql.gz, in local time. */
export function backupFileName(d: Date): string {
  return `harness-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.sql.gz`;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolves once the stream has released its file descriptor (Windows cannot delete an open file). */
function closed(ws: WriteStream): Promise<void> {
  if (ws.closed) return Promise.resolve();
  return new Promise((resolve) => {
    ws.once("close", () => resolve());
    ws.destroy();
  });
}

/**
 * Writes one backup and returns its path and size. Never overwrites: the file is created with
 * "wx", so a second backup in the same minute fails with "already exists" and the first is left
 * untouched. On any failure it rejects, after killing the dump and deleting the file this call
 * created (and only that file).
 */
export async function backup(opts: BackupOptions = {}): Promise<BackupResult> {
  const dir = opts.dir ?? "backups";
  const file = join(dir, backupFileName(opts.now ?? new Date()));
  const [cmd, ...args] = opts.command ?? DUMP_COMMAND;
  if (!cmd) throw new Error("no dump command");
  mkdirSync(dir, { recursive: true });

  let handle;
  try {
    handle = await open(file, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${file} already exists (one backup per minute); it was left untouched, try again next minute`);
    }
    throw new Error(`cannot create ${file}: ${message(err)}`);
  }
  // From here on the file is ours: every failure below deletes it.
  const out = handle.createWriteStream();
  let child: ReturnType<typeof spawn> | undefined;
  try {
    child = spawn(cmd, args, { stdio: ["ignore", "pipe", "inherit"] });
    const proc = child;
    const exited = new Promise<number>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code) => resolve(code ?? 1));
    });
    // Handled right away so a spawn error (docker not on PATH) can never be an unhandled rejection.
    const exit = exited.then(
      (code) => ({ code }),
      (error: unknown) => ({ error }),
    );
    let pipeError: unknown;
    try {
      await pipeline(proc.stdout!, createGzip(), out);
    } catch (err) {
      pipeError = err;
    }
    if (pipeError !== undefined && proc.exitCode === null && proc.signalCode === null) proc.kill();
    const result = await exit;
    if ("error" in result) throw new Error(`cannot run ${cmd}: ${message(result.error)}`);
    if (pipeError !== undefined) throw new Error(`writing ${file} failed: ${message(pipeError)}`);
    if (result.code !== 0) throw new Error(`pg_dump exited with code ${result.code}`);
    // Compare the dump itself, not the gzip header overhead: an empty dump gzips to ~20 bytes.
    const size = statSync(file).size;
    if (size <= 40) throw new Error("dump is empty");
    return { file, size };
  } catch (err) {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await closed(out);
    await rm(file, { force: true });
    throw err;
  }
}
