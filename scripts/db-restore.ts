// pnpm db:restore <file.sql.gz> [--db <name>] — gunzip a backup -> psql in the compose postgres container.
// Without --db it restores into the live database, after taking a safety backup (aborts if that fails).
// Logic and tests: scripts/lib/restore.ts.
import { parseRestoreArgs, realDeps, restore, USAGE } from "./lib/restore.js";

const args = parseRestoreArgs(process.argv.slice(2));
if (!args) {
  console.error(USAGE);
  process.exit(1);
}
process.exit(await restore(args, realDeps));
