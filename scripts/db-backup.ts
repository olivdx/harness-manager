// pg_dump (via the compose postgres container) -> gzip -> backups/harness-YYYYMMDD-HHmm.sql.gz
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";

const p2 = (n: number) => String(n).padStart(2, "0");
const d = new Date();
const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
const dir = "backups";
const file = join(dir, `harness-${stamp}.sql.gz`);

mkdirSync(dir, { recursive: true });

const dump = spawn(
  "docker",
  ["compose", "exec", "-T", "harness-postgres", "pg_dump", "-U", "harness", "--clean", "--if-exists", "harness"],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const exited = new Promise<number>((resolve, reject) => {
  dump.on("error", reject);
  dump.on("close", (code) => resolve(code ?? 1));
});

function fail(msg: string): never {
  rmSync(file, { force: true });
  console.error(`db:backup failed: ${msg}`);
  process.exit(1);
}

try {
  await pipeline(dump.stdout!, createGzip(), createWriteStream(file));
  const code = await exited;
  if (code !== 0) fail(`pg_dump exited with code ${code}`);
} catch (err) {
  fail((err as Error).message);
}

// Compare the dump itself, not the gzip header overhead: an empty dump gzips to ~20 bytes.
const size = statSync(file).size;
if (size <= 40) fail("dump is empty");
console.log(`${file} (${size} bytes)`);
