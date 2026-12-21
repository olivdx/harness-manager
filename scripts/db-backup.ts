// pnpm db:backup — pg_dump (via the compose postgres container) -> gzip -> backups/harness-YYYYMMDD-HHmm.sql.gz
// Logic and tests: scripts/lib/backup.ts.
import { backup } from "./lib/backup.js";

try {
  const { file, size } = await backup();
  console.log(`${file} (${size} bytes)`);
} catch (err) {
  console.error(`db:backup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
