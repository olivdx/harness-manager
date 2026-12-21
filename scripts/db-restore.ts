// gunzip a backup -> psql in the compose postgres container (single transaction, stop on first error).
// Usage: pnpm db:restore <file.sql.gz> [--db <name>]
import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const usage = "Usage: pnpm db:restore <backups/harness-YYYYMMDD-HHmm.sql.gz> [--db <name>]  (default db: harness)";

const args = process.argv.slice(2);
let file: string | undefined;
let db = "harness";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--db") {
    db = args[++i] ?? "";
  } else if (!file) {
    file = args[i];
  }
}
if (!file || !db) {
  console.error(usage);
  process.exit(1);
}
if (!existsSync(file)) {
  console.error(`db:restore: file not found: ${file}`);
  console.error(usage);
  process.exit(1);
}

// Fully decompress first so a truncated/corrupt gzip never reaches psql (which would commit a partial restore).
try {
  await pipeline(createReadStream(file), createGunzip(), new Writable({ write: (_c, _e, cb) => cb() }));
} catch (err) {
  console.error(`db:restore: ${file} is not a valid gzip file (${(err as Error).message}); nothing was restored`);
  process.exit(1);
}

const psql = spawn(
  "docker",
  ["compose", "exec", "-T", "harness-postgres", "psql", "-U", "harness", "-v", "ON_ERROR_STOP=1", "--single-transaction", db],
  { stdio: ["pipe", "inherit", "inherit"] },
);
const exited = new Promise<number>((resolve, reject) => {
  psql.on("error", reject);
  psql.on("close", (code) => resolve(code ?? 1));
});

let pipeFailed = false;
try {
  await pipeline(createReadStream(file), createGunzip(), psql.stdin!);
} catch (err) {
  // EPIPE is expected when psql aborts early; the exit code below carries that failure.
  if ((err as NodeJS.ErrnoException).code !== "EPIPE") {
    pipeFailed = true;
    console.error(`db:restore: ${(err as Error).message}`);
  }
}
const code = await exited;
if (pipeFailed || code !== 0) {
  console.error(`db:restore failed (psql exit code ${code}${pipeFailed ? ", input stream error" : ""})`);
  process.exit(1);
}
console.log(`restored ${file} into database "${db}"`);
